package org.fieldops.tracker

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject

object TrailPrefs {
    private const val SECURE_PREFS = "fieldops_secure"
    private const val TRAIL_PREFS = "fieldops_trail"

    private fun secure(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE)

    private fun trail(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences(TRAIL_PREFS, Context.MODE_PRIVATE)

    fun secureGet(ctx: Context, key: String): String? = secure(ctx).getString(key, null)

    fun secureSet(ctx: Context, key: String, value: String) {
        secure(ctx).edit().putString(key, value).apply()
        if (key == "fieldops.session") {
            try {
                val tok = JSONObject(value).optString("session_token", "")
                if (tok.isNotEmpty()) updateSessionToken(ctx, tok)
            } catch (_: Throwable) {
            }
        }
    }

    fun secureDelete(ctx: Context, key: String) {
        secure(ctx).edit().remove(key).apply()
        if (key == "fieldops.session") {
            setActive(ctx, false)
            updateSessionToken(ctx, "")
        }
    }

    fun saveStartConfig(ctx: Context, apiBaseUrl: String, sessionToken: String, captureEveryS: Int, distanceM: Int, startedAtIso: String) {
        trail(ctx).edit()
            .putBoolean("active", true)
            .putString("api_base_url", apiBaseUrl)
            .putString("session_token", sessionToken)
            .putInt("capture_every_s", captureEveryS.coerceAtLeast(5))
            .putInt("distance_m", distanceM.coerceAtLeast(0))
            .putString("started_at", startedAtIso)
            .remove("server_stop")
            .putInt("failures", 0)
            .putLong("next_at_ms", 0L)
            .apply()
    }

    fun setActive(ctx: Context, active: Boolean) {
        val ed = trail(ctx).edit().putBoolean("active", active)
        if (!active) ed.remove("started_at")
        ed.apply()
    }

    fun isActive(ctx: Context): Boolean = trail(ctx).getBoolean("active", false)
    fun apiBaseUrl(ctx: Context): String = trail(ctx).getString("api_base_url", BuildConfig.SERVER_URL) ?: BuildConfig.SERVER_URL
    fun sessionToken(ctx: Context): String = trail(ctx).getString("session_token", "") ?: ""
    fun updateSessionToken(ctx: Context, token: String) { trail(ctx).edit().putString("session_token", token).apply() }
    fun captureEveryS(ctx: Context): Int = trail(ctx).getInt("capture_every_s", 60).coerceAtLeast(5)
    fun distanceM(ctx: Context): Int = trail(ctx).getInt("distance_m", 0).coerceAtLeast(0)
    fun startedAt(ctx: Context): String? = trail(ctx).getString("started_at", null)
    fun lastAt(ctx: Context): String? = trail(ctx).getString("last_at", null)
    fun setLastAt(ctx: Context, iso: String?) {
        val ed = trail(ctx).edit()
        if (iso == null) ed.remove("last_at") else ed.putString("last_at", iso)
        ed.apply()
    }

    fun serverStop(ctx: Context): String? = trail(ctx).getString("server_stop", null)
    fun setServerStop(ctx: Context, code: String?) {
        val ed = trail(ctx).edit()
        if (code == null) ed.remove("server_stop") else ed.putString("server_stop", code)
        ed.apply()
    }

    fun failures(ctx: Context): Int = trail(ctx).getInt("failures", 0)
    fun nextAtMs(ctx: Context): Long = trail(ctx).getLong("next_at_ms", 0L)
    fun lastSendAt(ctx: Context): String? = trail(ctx).getString("last_send_at", null)
    fun lastSendOk(ctx: Context): Boolean? =
        if (trail(ctx).contains("last_send_ok")) trail(ctx).getBoolean("last_send_ok", false) else null
    fun lastError(ctx: Context): String? = trail(ctx).getString("last_error", null)

    fun recordSend(ctx: Context, ok: Boolean, failures: Int, nextAtMs: Long, atIso: String, err: String?) {
        val ed = trail(ctx).edit()
            .putBoolean("last_send_ok", ok)
            .putInt("failures", failures)
            .putLong("next_at_ms", nextAtMs)
            .putString("last_send_at", atIso)
        if (err == null) ed.remove("last_error") else ed.putString("last_error", err)
        ed.apply()
    }

    fun clearBufferMeta(ctx: Context) {
        trail(ctx).edit()
            .remove("last_at")
            .remove("server_stop")
            .remove("last_error")
            .putInt("failures", 0)
            .putLong("next_at_ms", 0L)
            .apply()
    }

    fun pushToken(ctx: Context): String? = trail(ctx).getString("push_token", null)
}
