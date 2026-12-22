package com.tmw.companion

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Generated reports in an in-memory database. Never touches production data. */
class AiReportStorageTest {
    private val ns="a".repeat(32)
    private fun id(n:Int)="%032x".format(n)
    private fun report(difficulty:Int,vararg genres:String)=JSONObject().put("report",JSONObject().put("difficulty",difficulty))
        .put("genres",JSONArray().also {list->genres.forEach {list.put(JSONObject().put("name",it))}})

    @Test fun fetchesOnlyChangesContinuesAfterInterruptionAndRemovesDeletedReports() {
        val pc=sortedMapOf<String,Pair<String,JSONObject>>()
        for(n in 1..120)pc[id(n)]="v1" to report(n%10+1,"Mystery")
        var fetched=0;var failAfter=Int.MAX_VALUE;var old=false;var catalog=ns
        val db=SQLiteDatabase.create(null)
        val store=AiReportStorage(db,request={body->
            if(old)null else {
                val answer=JSONObject().put("protocolVersion",1).put("catalogId",catalog)
                val ids=body.optJSONArray("ids")
                if(ids==null) {
                    val revision=pc.map {"${it.key}${it.value.first}"}.hashCode().toString()
                    if(body.getString("known")==revision)answer.put("revision",revision).put("unchanged",true)
                    else {
                        val rows=pc.filter {it.key>body.getString("after")}.entries.take(100)
                        answer.put("revision",revision).put("unchanged",false).put("items",JSONArray().also {out->rows.forEach {out.put(JSONArray().put(it.key).put(it.value.first))}})
                            .put("next",if(rows.size==100)rows.last().key else JSONObject.NULL)
                    }
                } else {
                    if(fetched>=failAfter)throw java.io.IOException("interrupted")
                    val wanted=List(ids.length()) {ids.getString(it)};val sent=wanted.take(30);fetched+=sent.size
                    answer.put("items",JSONArray().also {out->sent.forEach {out.put(JSONObject().put("id",it).put("version",pc[it]!!.first).put("report",pc[it]!!.second))}})
                        .put("remaining",JSONArray(wanted.drop(30)))
                }
            }
        },transaction={block->db.beginTransaction();try {block();db.setTransactionSuccessful()} finally {db.endTransaction()}},checkCancel={},progress={})
        try {
            failAfter=60
            try {store.sync(ns);fail("Interruption ignored")} catch(_:java.io.IOException) {}
            failAfter=Int.MAX_VALUE
            assertEquals(120L,store.sync(ns));assertEquals(120,fetched)
            assertEquals(120L,store.sync(ns));assertEquals(120,fetched)

            pc[id(1)]="v2" to report(9,"Horror","Comedy");pc.remove(id(2))
            assertEquals(119L,store.sync(ns));assertEquals(121,fetched)
            val row=store.summary(ns,id(1))!!
            assertEquals(9,row.getInt("difficulty"));assertEquals("[\"Horror\",\"Comedy\"]",row.getJSONArray("genres").toString())
            assertNull(store.summary(ns,id(2)))
            assertEquals("[\"Comedy\",\"Horror\",\"Mystery\"]",store.genres(ns).toString())
            assertEquals(9,store.report(JSONObject().put("ns",ns).put("id",id(1))).getJSONObject("report").getInt("difficulty"))

            // An older PC app or another library leaves the saved reports alone.
            old=true;assertNull(store.sync(ns));old=false
            catalog="b".repeat(32);try {store.sync(ns);fail("Other library accepted")} catch(_:IllegalArgumentException) {}
            assertNotNull(store.summary(ns,id(1)))
        } finally {db.close()}
    }
}
