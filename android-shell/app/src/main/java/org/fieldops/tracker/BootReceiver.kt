package org.fieldops.tracker

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (!TrailPrefs.isActive(context) || TrailPrefs.serverStop(context) != null) return

        val canStartFromBoot = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            context.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED &&
                LocationTrailService.hasLocationPermission(context)
        } else {
            LocationTrailService.hasLocationPermission(context)
        }
        if (!canStartFromBoot) return

        try {
            TrailWatchdogReceiver.schedule(context)
            context.startForegroundService(Intent(context, LocationTrailService::class.java))
        } catch (_: Throwable) {
        }
    }
}
