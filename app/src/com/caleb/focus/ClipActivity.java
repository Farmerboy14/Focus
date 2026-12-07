package com.caleb.focus;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * No screen of its own: the PC beside the phone starts it (over adb) for files and pictures on the shared clipboard.
 *   op=set, names=a.jpg/b.pdf : puts files the PC copied (already in ClipProvider's "in" folder) on the clipboard.
 *   op=grab, token=T          : if a new file or picture was copied on the phone, saves it to the "out" folder for
 *                               the PC, and writes out/latest.json (with T) either way. Reading the clipboard needs
 *                               focus, so it waits for it.
 */
public class ClipActivity extends Activity {
    private static final long MAX = 100L * 1024 * 1024;
    private boolean done;
    private String op;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        overridePendingTransition(0, 0);
        op = getIntent().getStringExtra("op");
        if ("set".equals(op)) {
            try { set(getIntent().getStringExtra("names")); } catch (Throwable ignored) { }
            done = true;
            close();
        } else if (!"grab".equals(op)) {
            done = true;
            close();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (!focus || done) return;
        done = true;
        String token = getIntent().getStringExtra("token");
        JSONObject out = new JSONObject();
        try {
            out.put("token", token == null ? "" : token);
            out.put("status", grab(out));
        } catch (Throwable t) {
            try { out.put("status", "error"); } catch (Throwable ignored) { }
        }
        try {
            OutputStream o = new FileOutputStream(new File(ClipProvider.dir(this, "out"), "latest.json"));
            o.write(out.toString().getBytes("UTF-8"));
            o.close();
        } catch (Throwable ignored) { }
        close();
    }

    private void close() {
        finish();
        overridePendingTransition(0, 0);
    }

    private SharedPreferences prefs() { return getSharedPreferences("clipshare", MODE_PRIVATE); }

    private void set(String names) {
        if (names == null) return;
        File in = ClipProvider.dir(this, "in");
        List<String> keep = new ArrayList<String>();
        for (String n : names.split("/")) {
            if (ClipProvider.okName(n) && new File(in, n).isFile()) keep.add(n);
        }
        if (keep.isEmpty()) return;
        Set<String> mimes = new HashSet<String>();
        for (String n : keep) mimes.add(ClipProvider.mime(n));
        String label = keep.size() == 1 ? keep.get(0) : keep.size() + " files";
        ClipDescription desc = new ClipDescription(label, mimes.toArray(new String[0]));
        ClipData cd = new ClipData(desc, new ClipData.Item(ClipProvider.uri("in", keep.get(0))));
        for (int i = 1; i < keep.size(); i++) cd.addItem(new ClipData.Item(ClipProvider.uri("in", keep.get(i))));
        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        cm.setPrimaryClip(cd);
        ClipDescription now = cm.getPrimaryClipDescription();
        if (now != null) prefs().edit().putLong("setTs", now.getTimestamp()).apply();
        // tidy up earlier copies
        File[] old = in.listFiles();
        if (old != null) for (File f : old) {
            if (!keep.contains(f.getName()) && System.currentTimeMillis() - f.lastModified() > 10 * 60000L) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    /** "new" (with items), "same" (already sent, or it came from the PC), "text", or "none". */
    private String grab(JSONObject out) throws Exception {
        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        ClipDescription desc = cm.getPrimaryClipDescription();
        if (desc == null) return "none";
        long ts = desc.getTimestamp();
        SharedPreferences p = prefs();
        if (ts == p.getLong("grabTs", -1) || ts == p.getLong("setTs", -1)) return "same";
        ClipData cd = cm.getPrimaryClip();
        if (cd == null || cd.getItemCount() == 0) return "none";
        File dir = ClipProvider.dir(this, "out");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) {
            //noinspection ResultOfMethodCallIgnored
            if (!"latest.json".equals(f.getName())) f.delete();
        }
        JSONArray items = new JSONArray();
        ContentResolver r = getContentResolver();
        Set<String> used = new HashSet<String>();
        for (int i = 0; i < cd.getItemCount() && items.length() < 10; i++) {
            Uri u = cd.getItemAt(i).getUri();
            if (u == null) continue;
            String name = nameOf(r, u);
            String mime = r.getType(u);
            if (mime == null) mime = ClipProvider.mime(name);
            name = unique(withExt(name, mime), used);
            File f = new File(dir, name);
            long n = copy(r, u, f);
            if (n <= 0) { //noinspection ResultOfMethodCallIgnored
                f.delete(); continue; }
            JSONObject it = new JSONObject();
            it.put("name", name);
            it.put("mime", mime);
            it.put("size", n);
            items.put(it);
        }
        p.edit().putLong("grabTs", ts).apply();
        if (items.length() == 0) return "text";
        out.put("items", items);
        out.put("ts", ts);
        return "new";
    }

    private static String nameOf(ContentResolver r, Uri u) {
        String n = null;
        Cursor c = null;
        try {
            c = r.query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
            if (c != null && c.moveToFirst()) n = c.getString(0);
        } catch (Throwable ignored) {
        } finally { if (c != null) c.close(); }
        if (n == null) n = u.getLastPathSegment();
        if (n == null) n = "Copied";
        n = n.replace('/', '_').replace('\\', '_').replace('\0', '_');
        while (n.startsWith(".")) n = n.substring(1);
        if (n.length() == 0) n = "Copied";
        return n.length() > 120 ? n.substring(n.length() - 120) : n;
    }

    private static String withExt(String name, String mime) {
        if (name.lastIndexOf('.') > 0) return name;
        String ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        return ext == null ? name : name + "." + ext;
    }

    private static String unique(String name, Set<String> used) {
        String n = name;
        int dot = name.lastIndexOf('.');
        for (int i = 2; used.contains(n); i++) n = dot > 0 ? name.substring(0, dot) + " (" + i + ")" + name.substring(dot) : name + " (" + i + ")";
        used.add(n);
        return n;
    }

    private static long copy(ContentResolver r, Uri u, File f) {
        InputStream in = null;
        OutputStream o = null;
        long n = 0;
        try {
            in = r.openInputStream(u);
            if (in == null) return 0;
            o = new FileOutputStream(f);
            byte[] buf = new byte[65536];
            int k;
            while ((k = in.read(buf)) > 0) {
                n += k;
                if (n > MAX) return 0;
                o.write(buf, 0, k);
            }
            return n;
        } catch (Throwable t) {
            return 0;
        } finally {
            try { if (in != null) in.close(); } catch (Throwable ignored) { }
            try { if (o != null) o.close(); } catch (Throwable ignored) { }
        }
    }
}
