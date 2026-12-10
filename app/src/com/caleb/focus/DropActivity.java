package com.caleb.focus;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ContentResolver;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.DragAndDropPermissions;
import android.view.DragEvent;
import android.view.View;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.Set;

/**
 * An invisible drop spot over the whole screen, for dragging something off the phone onto the PC beside it. When
 * the mouse is pushed off the phone with something held, the PC starts this (over adb), then lets go: whatever was
 * being dragged lands here, is saved to ClipProvider's "out" folder, and out/latest.json says so (with the PC's
 * token). Nothing dropped within a few seconds: it says "none" and goes.
 */
public class DropActivity extends Activity {
    private boolean done;
    private String token;
    private final Handler h = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        overridePendingTransition(0, 0);
        token = getIntent().getStringExtra("token");
        View v = new View(this);
        v.setOnDragListener(new View.OnDragListener() {
            @Override public boolean onDrag(View view, DragEvent e) {
                if (e.getAction() == DragEvent.ACTION_DROP) { take(e); return true; }
                return true;      // yes to everything: started, entered, location...
            }
        });
        setContentView(v);
        h.postDelayed(new Runnable() { @Override public void run() { finishWith("none", null, null); } }, 8000);
    }

    private void take(DragEvent e) {
        DragAndDropPermissions perms = null;
        try { perms = requestDragAndDropPermissions(e); } catch (Throwable ignored) { }
        JSONArray items = new JSONArray();
        StringBuilder text = new StringBuilder();
        try {
            ClipData cd = e.getClipData();
            File dir = ClipProvider.dir(this, "out");
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) {
                //noinspection ResultOfMethodCallIgnored
                if (!"latest.json".equals(f.getName())) f.delete();
            }
            ContentResolver r = getContentResolver();
            Set<String> used = new HashSet<String>();
            if (cd != null) for (int i = 0; i < cd.getItemCount() && items.length() < 10; i++) {
                ClipData.Item it = cd.getItemAt(i);
                Uri u = it.getUri();
                if (u == null) {
                    CharSequence t = it.getText();
                    if (t != null) { if (text.length() > 0) text.append('\n'); text.append(t); }
                    continue;
                }
                String name = ClipActivity.nameOf(r, u);
                String mime = r.getType(u);
                if (mime == null) {
                    ClipDescription d = e.getClipDescription();
                    mime = d != null && d.getMimeTypeCount() > 0 && !d.getMimeType(0).contains("*") ? d.getMimeType(0) : ClipProvider.mime(name);
                }
                name = ClipActivity.unique(ClipActivity.withExt(name, mime), used);
                File f = new File(dir, name);
                long n = ClipActivity.copy(r, u, f);
                if (n <= 0) { //noinspection ResultOfMethodCallIgnored
                    f.delete(); continue; }
                JSONObject j = new JSONObject();
                j.put("name", name); j.put("mime", mime); j.put("size", n);
                items.put(j);
            }
        } catch (Throwable ignored) {
        } finally { if (perms != null) perms.release(); }
        finishWith(items.length() > 0 || text.length() > 0 ? "new" : "none", items, text.toString());
    }

    private void finishWith(String status, JSONArray items, String text) {
        if (done) return;
        done = true;
        h.removeCallbacksAndMessages(null);
        try {
            JSONObject o = new JSONObject();
            o.put("token", token == null ? "" : token);
            o.put("status", status);
            if (items != null) o.put("items", items);
            if (text != null && text.length() > 0) o.put("text", text);
            OutputStream out = new FileOutputStream(new File(ClipProvider.dir(this, "out"), "latest.json"));
            out.write(o.toString().getBytes("UTF-8"));
            out.close();
        } catch (Throwable ignored) { }
        finish();
        overridePendingTransition(0, 0);
    }
}
