package org.fieldops.tracker

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock

class TrailWatchdogReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (!TrailPrefs.isActive(context) || TrailPrefs.serverStop(context) != null) {
            cancel(context)
            return
        }
        schedule(context)
        if (LocationTrailService.isRunning) return

        val bgGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            context.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
        } else {
            LocationTrailService.hasLocationPermission(context)
        }
        if (!bgGranted) return

        try {
            context.startForegroundService(Intent(context, LocationTrailService::class.java))
        } catch (_: Throwable) {
        }
    }

    companion object {
        private const val REQ_WATCHDOG = 4102
        private const val INTERVAL_MS = 5 * 60_000L

        private fun pending(context: Context): PendingIntent =
            PendingIntent.getBroadcast(
                context.applicationContext,
                REQ_WATCHDOG,
                Intent(context.applicationContext, TrailWatchdogReceiver::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

        fun schedule(context: Context) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            am.setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                SystemClock.elapsedRealtime() + INTERVAL_MS,
                pending(context)
            )
        }

        fun cancel(context: Context) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            am.cancel(pending(context))
        }
    }
}
