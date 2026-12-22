package com.tmw.companion

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject

/** Read-only copies of the AI reports shown on the PC. They can always be fetched again. */
internal class AiReportStorage(private val db:SQLiteDatabase,private val request:(JSONObject)->JSONObject?,
    private val transaction:(()->Unit)->Unit,private val checkCancel:()->Unit,private val progress:(String)->Unit) {
    init {
        db.execSQL("CREATE TABLE IF NOT EXISTS ai_reports(ns TEXT,id TEXT,version TEXT NOT NULL,difficulty INTEGER NOT NULL,json TEXT NOT NULL,PRIMARY KEY(ns,id))")
        db.execSQL("CREATE TABLE IF NOT EXISTS ai_report_genres(ns TEXT,id TEXT,name TEXT NOT NULL,PRIMARY KEY(ns,id,name))")
        db.execSQL("CREATE INDEX IF NOT EXISTS ai_report_genre_names ON ai_report_genres(ns,name,id)")
        db.execSQL("CREATE TABLE IF NOT EXISTS ai_report_state(ns TEXT PRIMARY KEY,revision TEXT NOT NULL)")
    }
    private fun valid(id:String):String {require(id.matches(Regex("[a-f0-9]{32}")));return id}
    /** Returns the number of reports held, or null when the PC app is too old to send them. */
    fun sync(ns:String):Long? {
        val known=db.rawQuery("SELECT revision FROM ai_report_state WHERE ns=?",arrayOf(ns)).use {if(it.moveToFirst())it.getString(0) else ""}
        var attempts=0
        while(true) {
            val wanted=LinkedHashMap<String,String>();var after="";var revision="";var changed=false
            while(true) {
                checkCancel()
                val page=request(JSONObject().put("known",known).put("after",after))?:return null
                accept(page,ns)
                if(page.optBoolean("unchanged"))return count(ns)
                if(revision.isNotEmpty() && page.getString("revision")!=revision) {changed=true;break}
                revision=page.getString("revision")
                val items=page.getJSONArray("items");require(items.length()<=4000)
                for(i in 0 until items.length()) {val item=items.getJSONArray(i);wanted[valid(item.getString(0))]=item.getString(1)}
                if(page.isNull("next"))break
                val next=valid(page.getString("next"));require(next>after);after=next
            }
            if(changed) {check(attempts++<3) {"AI reports kept changing on the PC; refresh again later"};continue}
            val held=HashMap<String,String>()
            db.rawQuery("SELECT id,version FROM ai_reports WHERE ns=?",arrayOf(ns)).use {while(it.moveToNext())held[it.getString(0)]=it.getString(1)}
            for(batch in held.keys.filter {it !in wanted}.chunked(250))transaction {batch.forEach {remove(ns,it)}}
            // Each batch is complete by itself, so an interrupted refresh continues where it stopped.
            val missing=ArrayDeque(wanted.filter {(id,version)->held[id]!=version}.keys)
            val total=missing.size
            while(missing.isNotEmpty()) {
                checkCancel()
                val ids=List(minOf(50,missing.size)) {missing.removeFirst()}
                val page=request(JSONObject().put("ids",JSONArray(ids)))?:return null
                accept(page,ns)
                val items=page.getJSONArray("items");require(items.length()<=ids.size)
                transaction {for(i in 0 until items.length()) {val item=items.getJSONObject(i);require(item.getString("id") in ids);save(ns,item)}}
                val remaining=page.getJSONArray("remaining")
                require(remaining.length()<ids.size) {"The PC sent no AI reports"}
                for(i in 0 until remaining.length())missing.addLast(valid(remaining.getString(i)))
                progress("AI reports: ${total-missing.size} of $total")
            }
            db.execSQL("INSERT OR REPLACE INTO ai_report_state VALUES(?,?)",arrayOf(ns,revision))
            return count(ns)
        }
    }
    private fun accept(page:JSONObject,ns:String) {requireProtocol(page,1);require(page.getString("catalogId")==ns) {"The PC library changed; refresh again"}}
    private fun count(ns:String)=db.rawQuery("SELECT count(*) FROM ai_reports WHERE ns=?",arrayOf(ns)).use {it.moveToFirst();it.getLong(0)}
    private fun remove(ns:String,id:String) {for(table in listOf("ai_reports","ai_report_genres"))db.execSQL("DELETE FROM $table WHERE ns=? AND id=?",arrayOf(ns,id))}
    private fun save(ns:String,item:JSONObject) {
        val id=valid(item.getString("id"));val report=item.getJSONObject("report")
        remove(ns,id)
        db.execSQL("INSERT INTO ai_reports VALUES(?,?,?,?,?)",arrayOf<Any>(ns,id,item.getString("version"),report.getJSONObject("report").getInt("difficulty"),report.toString()))
        val genres=report.getJSONArray("genres")
        for(i in 0 until genres.length())db.execSQL("INSERT OR IGNORE INTO ai_report_genres VALUES(?,?,?)",arrayOf(ns,id,genres.getJSONObject(i).getString("name")))
    }
    fun report(args:JSONObject):JSONObject {
        val key=arrayOf(valid(args.getString("ns")),valid(args.getString("id")))
        return db.rawQuery("SELECT json FROM ai_reports WHERE ns=? AND id=?",key).use {require(it.moveToFirst()) {"No AI report for this book"};JSONObject(it.getString(0))}
    }
    /** The short form for a row in the catalog. */
    fun summary(ns:String,id:String):JSONObject? {
        val difficulty=db.rawQuery("SELECT difficulty FROM ai_reports WHERE ns=? AND id=?",arrayOf(ns,id)).use {if(it.moveToFirst())it.getInt(0) else return null}
        return JSONObject().put("difficulty",difficulty).put("genres",names("SELECT name FROM ai_report_genres WHERE ns=? AND id=? ORDER BY rowid",arrayOf(ns,id)))
    }
    fun genres(ns:String)=names("SELECT DISTINCT name FROM ai_report_genres WHERE ns=? ORDER BY name COLLATE NOCASE",arrayOf(ns))
    private fun names(sql:String,args:Array<String>)=JSONArray().also {out ->db.rawQuery(sql,args).use {while(it.moveToNext())out.put(it.getString(0))}}
}
