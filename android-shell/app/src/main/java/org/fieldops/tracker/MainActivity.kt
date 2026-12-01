package org.fieldops.tracker

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedDispatcher
import org.json.JSONObject
import java.io.File
import java.time.Instant

class MainActivity : Activity() {
    private lateinit var webView: WebView

    @Volatile
    private var currentPageUrl: String? = null
    private var pendingWebPerm: PermissionRequest? = null
    private var pendingGeoOrigin: String? = null
    private var pendingGeoCallback: GeolocationPermissions.Callback? = null
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCaptureUri: Uri? = null
    private var pendingCaptureFile: File? = null

    private val allowedUri: Uri = Uri.parse(BuildConfig.SERVER_URL)

    fun isAllowedOrigin(candidateUrl: String?): Boolean {
        if (candidateUrl.isNullOrBlank()) return false
        val u = try { Uri.parse(candidateUrl) } catch (_: Throwable) { return false }
        val schemeA = allowedUri.scheme?.lowercase() ?: return false
        val schemeB = u.scheme?.lowercase() ?: return false
        val hostA = allowedUri.host?.lowercase() ?: return false
        val hostB = u.host?.lowercase() ?: return false
        val portA = effectivePort(schemeA, allowedUri.port)
        val portB = effectivePort(schemeB, u.port)
        return schemeA == schemeB && hostA == hostB && portA == portB
    }

    private fun effectivePort(scheme: String, port: Int): Int =
        if (port != -1) port else if (scheme == "https") 443 else 80

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }

        webView.addJavascriptInterface(FieldOpsBridge(), "FieldOpsAndroid")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url?.toString() ?: return false
                if (isAllowedOrigin(target)) return false
                if (request.isForMainFrame) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    } catch (_: Throwable) {
                    }
                }
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                currentPageUrl = url
                super.onPageStarted(view, url, favicon)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                currentPageUrl = url
                super.onPageFinished(view, url)
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                currentPageUrl = url
                super.doUpdateVisitedHistory(view, url, isReload)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                if (!isAllowedOrigin(request.origin?.toString())) {
                    request.deny()
                    return
                }
                val wantsCamera = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                if (!wantsCamera) {
                    request.deny()
                    return
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else {
                    pendingWebPerm?.deny()
                    pendingWebPerm = request
                    requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA)
                }
            }

            override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) {
                if (!isAllowedOrigin(origin)) {
                    callback.invoke(origin, false, false)
                    return
                }
                if (LocationTrailService.hasLocationPermission(this@MainActivity)) {
                    callback.invoke(origin, true, false)
                } else {
                    pendingGeoOrigin = origin
                    pendingGeoCallback = callback
                    requestPermissions(
                        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                        REQ_GEO
                    )
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                if (!isAllowedOrigin(currentPageUrl)) {
                    filePathCallback.onReceiveValue(null)
                    return false
                }
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = filePathCallback
                if (fileChooserParams.isCaptureEnabled && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_FILE_CAMERA)
                    return true
                }
                return launchCameraOrPicker(fileChooserParams.isCaptureEnabled)
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIF)
            }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        }

        val entryUrl = "${BuildConfig.SERVER_URL.trimEnd('/')}/#/phone"
        currentPageUrl = entryUrl
        webView.loadUrl(entryUrl)
    }

    private fun launchCameraOrPicker(preferCamera: Boolean): Boolean {
        try {
            val (file, uri) = CaptureFileProvider.newCaptureUri(this)
            pendingCaptureFile = file
            pendingCaptureUri = uri
            val camIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (preferCamera) {
                startActivityForResult(camIntent, REQ_CHOOSE_FILE)
                return true
            }
            val pickIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/*"
            }
            val chooser = Intent.createChooser(pickIntent, "Choose photo").apply {
                putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camIntent))
            }
            startActivityForResult(chooser, REQ_CHOOSE_FILE)
            return true
        } catch (_: Throwable) {
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = null
            return false
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val granted = grantResults.any { it == PackageManager.PERMISSION_GRANTED }
        when (requestCode) {
            REQ_CAMERA -> {
                val req = pendingWebPerm
                pendingWebPerm = null
                if (req != null) {
                    if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else req.deny()
                }
            }
            REQ_GEO -> {
                val cb = pendingGeoCallback
                val orig = pendingGeoOrigin
                pendingGeoCallback = null
                pendingGeoOrigin = null
                cb?.invoke(orig, granted, false)
            }
            REQ_FILE_CAMERA -> {
                launchCameraOrPicker(preferCamera = granted)
            }
        }
    }

    @Deprecated("Deprecated in API 33")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_CHOOSE_FILE) return
        val cb = pendingFileCallback
        pendingFileCallback = null
        if (resultCode != RESULT_OK) {
            cb?.onReceiveValue(null)
            return
        }
        val dataUri = data?.data
        val capFile = pendingCaptureFile
        val capUri = pendingCaptureUri
        val result = when {
            dataUri != null -> arrayOf(dataUri)
            capFile != null && capFile.exists() && capFile.length() > 0L && capUri != null -> arrayOf(capUri)
            else -> null
        }
        cb?.onReceiveValue(result)
    }

    @Deprecated("Deprecated in API 33")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    private fun isEmulatorBuild(): Boolean =
        Build.FINGERPRINT.startsWith("generic") ||
            Build.MODEL.contains("google_sdk") ||
            Build.MODEL.contains("Emulator") ||
            Build.MODEL.contains("Android SDK built for") ||
            Build.HARDWARE.contains("goldfish") ||
            Build.HARDWARE.contains("ranchu")

    private fun isRootedHeuristic(): Boolean {
        val paths = arrayOf("/system/app/Superuser.apk", "/sbin/su", "/system/bin/su", "/system/xbin/su", "/data/local/xbin/su", "/data/local/bin/su")
        return paths.any { File(it).exists() }
    }

    inner class FieldOpsBridge {
        private fun trusted(): Boolean = isAllowedOrigin(currentPageUrl)

        @JavascriptInterface
        fun getDeviceInfo(): String {
            if (!trusted()) return "{}"
            return JSONObject().apply {
                put("osName", "Android")
                put("osVersion", Build.VERSION.RELEASE ?: JSONObject.NULL)
                put("modelName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                put("appVersion", BuildConfig.VERSION_NAME)
                put("isDevice", !isEmulatorBuild())
                put("rooted", isRootedHeuristic())
            }.toString()
        }

        @JavascriptInterface
        fun secureGet(key: String): String? =
            if (!trusted()) null else TrailPrefs.secureGet(this@MainActivity, key)

        @JavascriptInterface
        fun secureSet(key: String, value: String) {
            if (!trusted()) return
            TrailPrefs.secureSet(this@MainActivity, key, value)
        }

        @JavascriptInterface
        fun secureDelete(key: String) {
            if (!trusted()) return
            TrailPrefs.secureDelete(this@MainActivity, key)
        }

        @JavascriptInterface
        fun startTrail(configJson: String): String {
            if (!trusted()) return "untrusted_origin"
            if (!LocationTrailService.hasLocationPermission(this@MainActivity)) {
                runOnUiThread {
                    requestPermissions(
                        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                        REQ_TRAIL_FG
                    )
                }
                return "no_permission"
            }
            return try {
                val cfg = JSONObject(configJson)
                val apiBaseUrl = cfg.optString("apiBaseUrl", BuildConfig.SERVER_URL).ifBlank { BuildConfig.SERVER_URL }
                if (!isAllowedOrigin(apiBaseUrl)) return "untrusted_origin"
                val sessionToken = cfg.optString("sessionToken", TrailPrefs.sessionToken(this@MainActivity))
                val everyS = cfg.optInt("captureEveryS", 60).coerceAtLeast(5)
                val distM = cfg.optInt("distanceM", 0).coerceAtLeast(0)
                TrailPrefs.saveStartConfig(this@MainActivity, apiBaseUrl, sessionToken, everyS, distM, Instant.now().toString())
                TrailWatchdogReceiver.schedule(this@MainActivity)
                startForegroundService(Intent(this@MainActivity, LocationTrailService::class.java))
                "started"
            } catch (_: Throwable) {
                "unavailable"
            }
        }

        @JavascriptInterface
        fun stopTrail(clearBuffer: Boolean) {
            if (!trusted()) return
            TrailPrefs.setActive(this@MainActivity, false)
            TrailWatchdogReceiver.cancel(this@MainActivity)
            stopService(Intent(this@MainActivity, LocationTrailService::class.java))
            if (clearBuffer) {
                TrailDatabase.get(this@MainActivity).clear()
                TrailPrefs.clearBufferMeta(this@MainActivity)
            }
        }

        @JavascriptInterface
        fun updateSessionToken(sessionToken: String) {
            if (!trusted()) return
            TrailPrefs.updateSessionToken(this@MainActivity, sessionToken)
        }

        @JavascriptInterface
        fun clearTrailBuffer() {
            if (!trusted()) return
            TrailDatabase.get(this@MainActivity).clear()
            TrailPrefs.clearBufferMeta(this@MainActivity)
        }

        @JavascriptInterface
        fun getTrailState(): String {
            if (!trusted()) return "{}"
            val fg = LocationTrailService.hasLocationPermission(this@MainActivity)
            val bg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
            } else {
                fg
            }
            val perm = when {
                !fg -> "denied"
                bg -> "always"
                else -> "while_in_use"
            }
            val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            val gpsOn = lm != null && (lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER))
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            val batteryExempt = pm?.isIgnoringBatteryOptimizations(packageName) == true
            val sendOk = TrailPrefs.lastSendOk(this@MainActivity)

            return JSONObject().apply {
                put("perm", perm)
                put("gpsOn", gpsOn)
                put("batteryExempt", batteryExempt)
                put("running", LocationTrailService.isRunning)
                put("waiting", TrailDatabase.get(this@MainActivity).count())
                put("lastAt", TrailPrefs.lastAt(this@MainActivity) ?: JSONObject.NULL)
                put("startedAt", TrailPrefs.startedAt(this@MainActivity) ?: JSONObject.NULL)
                put("serverStop", TrailPrefs.serverStop(this@MainActivity) ?: JSONObject.NULL)
                put("lastSendAt", TrailPrefs.lastSendAt(this@MainActivity) ?: JSONObject.NULL)
                put("lastSendOk", sendOk ?: JSONObject.NULL)
                put("lastError", TrailPrefs.lastError(this@MainActivity) ?: JSONObject.NULL)
            }.toString()
        }

        @JavascriptInterface
        fun getCurrentFix(): String {
            if (!trusted()) return ""
            if (LocationTrailService.latestFixJson.isNotEmpty()) return LocationTrailService.latestFixJson
            if (!LocationTrailService.hasLocationPermission(this@MainActivity)) return ""
            val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return ""
            return try {
                val gps = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                val net = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                val best = when {
                    gps != null && net != null -> if (gps.time >= net.time) gps else net
                    gps != null -> gps
                    else -> net
                } ?: return ""
                JSONObject().apply {
                    put("lat", best.latitude)
                    put("lng", best.longitude)
                    if (best.hasAccuracy()) put("accuracy", best.accuracy.toDouble()) else put("accuracy", JSONObject.NULL)
                    put("timestamp", best.time)
                    put("mocked", LocationTrailService.isMockedLocation(best))
                }.toString()
            } catch (_: SecurityException) {
                ""
            }
        }

        @JavascriptInterface
        fun requestLocationAlways() {
            if (!trusted()) return
            runOnUiThread {
                if (!LocationTrailService.hasLocationPermission(this@MainActivity)) {
                    requestPermissions(
                        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                        REQ_TRAIL_FG
                    )
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                    checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED
                ) {
                    requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), REQ_TRAIL_BG)
                }
            }
        }

        @JavascriptInterface
        fun openLocationSettings() {
            if (!trusted()) return
            runOnUiThread {
                try { startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) } catch (_: Throwable) {}
            }
        }

        @JavascriptInterface
        fun openAppSettings() {
            if (!trusted()) return
            runOnUiThread {
                try {
                    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
                } catch (_: Throwable) {}
            }
        }

        @JavascriptInterface
        fun requestBatteryExemption() {
            if (!trusted()) return
            runOnUiThread {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
                if (pm?.isIgnoringBatteryOptimizations(packageName) == true) return@runOnUiThread
                try {
                    startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                } catch (_: Throwable) {
                    try { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } catch (_: Throwable) {}
                }
            }
        }

        @JavascriptInterface
        fun getPushToken(): String? =
            if (!trusted()) null else TrailPrefs.pushToken(this@MainActivity)
    }

    companion object {
        private const val REQ_CAMERA = 5101
        private const val REQ_GEO = 5102
        private const val REQ_FILE_CAMERA = 5103
        private const val REQ_CHOOSE_FILE = 5104
        private const val REQ_TRAIL_FG = 5105
        private const val REQ_TRAIL_BG = 5106
        private const val REQ_NOTIF = 5107
    }
}
