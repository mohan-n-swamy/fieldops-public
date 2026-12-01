package org.fieldops.tracker

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

data class QueuedPoint(
    val recordedAt: String,
    val latE6: Long,
    val lngE6: Long,
    val accuracyM: Int?,
    val mockLocation: Boolean,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("recorded_at", recordedAt)
        put("lat_e6", latE6)
        put("lng_e6", lngE6)
        if (accuracyM != null) put("accuracy_m", accuracyM) else put("accuracy_m", JSONObject.NULL)
        put("mock_location", mockLocation)
    }
}

class TrailDatabase private constructor(ctx: Context) :
    SQLiteOpenHelper(ctx.applicationContext, "fieldops_trail.db", null, 1) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS location_outbox (
                recorded_at TEXT PRIMARY KEY,
                lat_e6 INTEGER NOT NULL,
                lng_e6 INTEGER NOT NULL,
                accuracy_m INTEGER,
                mock INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        onCreate(db)
    }

    @Synchronized
    fun insertPoint(p: QueuedPoint) {
        val db = writableDatabase
        val cv = ContentValues().apply {
            put("recorded_at", p.recordedAt)
            put("lat_e6", p.latE6)
            put("lng_e6", p.lngE6)
            if (p.accuracyM != null) put("accuracy_m", p.accuracyM) else putNull("accuracy_m")
            put("mock", if (p.mockLocation) 1 else 0)
        }
        db.insertWithOnConflict("location_outbox", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        val over = countInternal(db) - QUEUE_CAP
        if (over > 0) {
            db.execSQL(
                "DELETE FROM location_outbox WHERE recorded_at IN (SELECT recorded_at FROM location_outbox ORDER BY recorded_at LIMIT ?)",
                arrayOf(over)
            )
        }
    }

    @Synchronized
    fun listBatch(limit: Int = BATCH_MAX): List<QueuedPoint> {
        val out = ArrayList<QueuedPoint>()
        readableDatabase.rawQuery(
            "SELECT recorded_at, lat_e6, lng_e6, accuracy_m, mock FROM location_outbox ORDER BY recorded_at LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    QueuedPoint(
                        recordedAt = c.getString(0),
                        latE6 = c.getLong(1),
                        lngE6 = c.getLong(2),
                        accuracyM = if (c.isNull(3)) null else c.getInt(3),
                        mockLocation = c.getInt(4) == 1
                    )
                )
            }
        }
        return out
    }

    @Synchronized
    fun removeBatch(recordedAtList: List<String>) {
        if (recordedAtList.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (ts in recordedAtList) {
                db.delete("location_outbox", "recorded_at = ?", arrayOf(ts))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun count(): Int = countInternal(readableDatabase)

    private fun countInternal(db: SQLiteDatabase): Int {
        db.rawQuery("SELECT COUNT(*) FROM location_outbox", null).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    @Synchronized
    fun clear() {
        writableDatabase.delete("location_outbox", null, null)
    }

    companion object {
        const val BATCH_MAX = 200
        const val QUEUE_CAP = 2000

        @Volatile
        private var instance: TrailDatabase? = null

        fun get(ctx: Context): TrailDatabase =
            instance ?: synchronized(this) {
                instance ?: TrailDatabase(ctx).also { instance = it }
            }
    }
}
