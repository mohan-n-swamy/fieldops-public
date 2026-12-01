package org.fieldops.tracker

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong

class LocationTrailService : Service(), LocationListener {
    private val uploader = Executors.newSingleThreadExecutor()
    private var locationManager: LocationManager? = null
    private var lastKeptMs: Long = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notif = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(NOTIF_ID, notif)
            }
        } catch (_: Throwable) {
            isRunning = false
            stopSelf()
            return START_NOT_STICKY
        }

        if (!TrailPrefs.isActive(this) || !hasLocationPermission(this)) {
            isRunning = false
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        isRunning = true
        registerListeners()
        triggerFlush(force = true)
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        try {
            locationManager?.removeUpdates(this)
        } catch (_: SecurityException) {
        }
        uploader.shutdownNow()
        super.onDestroy()
    }

    private fun registerListeners() {
        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        locationManager = lm
        try {
            lm.removeUpdates(this)
            val intervalMs = TrailPrefs.captureEveryS(this) * 1000L
            val distM = TrailPrefs.distanceM(this).toFloat()
            if (lm.allProviders.contains(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, intervalMs, distM, this, Looper.getMainLooper())
            }
            if (lm.allProviders.contains(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, intervalMs, distM, this, Looper.getMainLooper())
            }
        } catch (_: SecurityException) {
        }
    }

    override fun onLocationChanged(loc: Location) {
        val mocked = isMockedLocation(loc)
        val ts = if (loc.time > 0L) loc.time else System.currentTimeMillis()
        latestFixJson = JSONObject().apply {
            put("lat", loc.latitude)
            put("lng", loc.longitude)
            if (loc.hasAccuracy()) put("accuracy", loc.accuracy.toDouble()) else put("accuracy", JSONObject.NULL)
            put("timestamp", ts)
            put("mocked", mocked)
        }.toString()

        if (!TrailPrefs.isActive(this) || TrailPrefs.serverStop(this) != null) return
        val nowMs = System.currentTimeMillis()
        if (ts > nowMs + 5 * 60_000L) return
        val minGapMs = (TrailPrefs.captureEveryS(this) * 800L)
        if (lastKeptMs > 0L && ts - lastKeptMs < minGapMs) return
        if (!loc.latitude.isFinite() || !loc.longitude.isFinite() || abs(loc.latitude) > 90.0 || abs(loc.longitude) > 180.0) return

        val iso = Instant.ofEpochMilli(ts).toString()
        val pt = QueuedPoint(
            recordedAt = iso,
            latE6 = (loc.latitude * 1_000_000.0).roundToLong(),
            lngE6 = (loc.longitude * 1_000_000.0).roundToLong(),
            accuracyM = if (loc.hasAccuracy() && loc.accuracy >= 0f) loc.accuracy.roundToInt() else null,
            mockLocation = mocked
        )
        TrailDatabase.get(this).insertPoint(pt)
        lastKeptMs = ts
        TrailPrefs.setLastAt(this, iso)
        triggerFlush(force = false)
    }

    @Deprecated("Deprecated in API 29")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}

    private fun triggerFlush(force: Boolean) {
        if (uploader.isShutdown) return
        uploader.execute { flushLoop(force) }
    }

    private fun flushLoop(force: Boolean) {
        val nowMs = System.currentTimeMillis()
        if (!force && nowMs < TrailPrefs.nextAtMs(this)) return
        val token = TrailPrefs.sessionToken(this)
        if (token.isBlank()) return
        val base = TrailPrefs.apiBaseUrl(this).trimEnd('/')
        val db = TrailDatabase.get(this)

        for (batchIdx in 0 until 10) {
            val batch = db.listBatch(TrailDatabase.BATCH_MAX)
            if (batch.isEmpty()) break
            val sentIso = Instant.now().toString()
            val payload = JSONObject().apply {
                put("device_sent_at", sentIso)
                put("points", JSONArray().also { arr -> batch.forEach { arr.put(it.toJson()) } })
            }.toString()

            var status: Int? = null
            var bodyText = ""
            try {
                val conn = (URL("$base/v1/me/location").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Idempotency-Key", UUID.randomUUID().toString())
                }
                conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
                status = conn.responseCode
                val stream = if (status in 200..299) conn.inputStream else conn.errorStream
                bodyText = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                conn.disconnect()
            } catch (e: Throwable) {
                val fails = TrailPrefs.failures(this) + 1
                TrailPrefs.recordSend(this, false, fails, System.currentTimeMillis() + backoffMs(fails), sentIso, e.message ?: "network_error")
                return
            }

            if (status == 401 || status == 408 || status == 429 || status >= 500) {
                val fails = TrailPrefs.failures(this) + 1
                TrailPrefs.recordSend(this, false, fails, System.currentTimeMillis() + backoffMs(fails), sentIso, "http_$status")
                return
            }

            if (status != 200) {
                db.removeBatch(batch.map { it.recordedAt })
                TrailPrefs.recordSend(this, false, 0, 0L, sentIso, "dropped_http_$status")
                continue
            }

            val code = try { JSONObject(bodyText).optString("code", "") } catch (_: Throwable) { "" }
            if (code != "ok" && code != "retention_not_set" && code != "consent_missing") {
                val fails = TrailPrefs.failures(this) + 1
                TrailPrefs.recordSend(this, false, fails, System.currentTimeMillis() + backoffMs(fails), sentIso, "unexpected_body")
                return
            }

            db.removeBatch(batch.map { it.recordedAt })
            TrailPrefs.recordSend(this, true, 0, 0L, sentIso, null)
            if (code == "retention_not_set" || code == "consent_missing") {
                TrailPrefs.setServerStop(this, code)
                db.clear()
                TrailPrefs.setActive(this, false)
                TrailWatchdogReceiver.cancel(this)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return
            }
        }
    }

    private fun backoffMs(failures: Int): Long {
        val table = longArrayOf(30_000L, 60_000L, 120_000L, 300_000L, 600_000L, 900_000L)
        return table[(failures - 1).coerceIn(0, table.lastIndex)]
    }

    private fun ensureChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "On-shift location trail",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Shown while fieldops records location during an active shift."
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val launch = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("fieldops is recording your location")
            .setContentText("Recording while you are on shift. Pauses on break and stops at check-out.")
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "fieldops_location_trail"
        private const val NOTIF_ID = 4101

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var latestFixJson: String = ""
            private set

        fun isMockedLocation(loc: Location): Boolean =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                loc.isMock
            } else {
                @Suppress("DEPRECATION")
                loc.isFromMockProvider
            }

        fun hasLocationPermission(ctx: Context): Boolean =
            ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }
}
