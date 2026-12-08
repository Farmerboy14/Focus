package com.caleb.focus;

import android.content.ComponentName;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * One player for YouTube Music on the phone and the PC beside it.
 *   The phone's own playback: YouTube Music's media session (needs notification access, MediaListener).
 *   The PC's playback: sent by the PC over its adb connection (MediaProvider), with commands for the PC queued here
 *   until the PC next asks (about every second and a half).
 */
public final class Music {
    public static final String YTM = "com.google.android.apps.youtube.music";
    private static Music one;

    public static synchronized Music get(Context c) {
        if (one == null) one = new Music(c.getApplicationContext());
        return one;
    }

    /** What's playing on one device. */
    public static final class Now {
        public String device = "phone";       // "phone" or "pc"
        public String title = "", artist = "", album = "";
        public boolean playing;
        public long positionMs, durationMs, at;   // position as of `at` (wall clock)
        public Bitmap art;
        public String artId = "";

        public long position() {
            long p = positionMs + (playing ? System.currentTimeMillis() - at : 0);
            return durationMs > 0 ? Math.max(0, Math.min(durationMs, p)) : Math.max(0, p);
        }
        public boolean has() { return title != null && title.length() > 0; }
    }

    private final Context ctx;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final List<Runnable> watchers = new ArrayList<Runnable>();
    private MediaController controller;
    private Now phone, pc;
    private long pcHeard;
    private final List<String> pcCmds = new ArrayList<String>();
    private boolean listening;

    private Music(Context c) { ctx = c; }

    // ---------- permission ----------

    public boolean allowed() {
        String on = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
        return on != null && on.contains(new ComponentName(ctx, MediaListener.class).flattenToString());
    }

    // ---------- the phone's own playback ----------

    private final MediaController.Callback cb = new MediaController.Callback() {
        @Override public void onMetadataChanged(MediaMetadata m) { snapshot(); }
        @Override public void onPlaybackStateChanged(PlaybackState s) { snapshot(); }
        @Override public void onSessionDestroyed() { refresh(); }
    };

    private final MediaSessionManager.OnActiveSessionsChangedListener sessions = new MediaSessionManager.OnActiveSessionsChangedListener() {
        @Override public void onActiveSessionsChanged(List<MediaController> list) { pick(list); }
    };

    /** Looks for YouTube Music's session again (after access is granted, or it starts or stops). */
    public void refresh() {
        h.post(new Runnable() {
            @Override public void run() {
                if (!allowed()) { pick(null); return; }
                try {
                    MediaSessionManager m = (MediaSessionManager) ctx.getSystemService(Context.MEDIA_SESSION_SERVICE);
                    ComponentName cn = new ComponentName(ctx, MediaListener.class);
                    if (!listening) { m.addOnActiveSessionsChangedListener(sessions, cn, h); listening = true; }
                    pick(m.getActiveSessions(cn));
                } catch (Throwable t) { pick(null); }
            }
        });
    }

    private void pick(List<MediaController> list) {
        MediaController found = null;
        if (list != null) for (MediaController c : list) if (YTM.equals(c.getPackageName())) { found = c; break; }
        if (controller != null && (found == null || !found.getSessionToken().equals(controller.getSessionToken()))) {
            try { controller.unregisterCallback(cb); } catch (Throwable ignored) { }
            controller = null;
        }
        if (found != null && controller == null) {
            controller = found;
            controller.registerCallback(cb, h);
        }
        snapshot();
    }

    private void snapshot() {
        Now n = null;
        MediaController c = controller;
        if (c != null) {
            MediaMetadata m = c.getMetadata();
            PlaybackState s = c.getPlaybackState();
            if (m != null) {
                n = new Now();
                n.title = str(m.getString(MediaMetadata.METADATA_KEY_TITLE));
                n.artist = str(m.getString(MediaMetadata.METADATA_KEY_ARTIST));
                n.album = str(m.getString(MediaMetadata.METADATA_KEY_ALBUM));
                n.durationMs = Math.max(0, m.getLong(MediaMetadata.METADATA_KEY_DURATION));
                n.art = m.getBitmap(MediaMetadata.METADATA_KEY_ART);
                if (n.art == null) n.art = m.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
                n.artId = Integer.toHexString((n.title + "|" + n.artist + "|" + n.album).hashCode());
                if (s != null) {
                    n.playing = s.getState() == PlaybackState.STATE_PLAYING || s.getState() == PlaybackState.STATE_BUFFERING;
                    long p = s.getPosition();
                    if (n.playing && s.getLastPositionUpdateTime() > 0) p += (long) ((SystemClock.elapsedRealtime() - s.getLastPositionUpdateTime()) * s.getPlaybackSpeed());
                    n.positionMs = Math.max(0, p);
                }
                n.at = System.currentTimeMillis();
                if (!n.has()) n = null;
            }
        }
        boolean newArt = n != null && n.art != null && (phone == null || !n.artId.equals(phone.artId));
        synchronized (this) { phone = n; }
        if (newArt) saveArt(n);
        changed();
    }

    private void saveArt(Now n) {
        try {
            Bitmap b = n.art;
            int w = b.getWidth(), hh = b.getHeight();
            float k = 360f / Math.max(w, hh);
            if (k < 1) b = Bitmap.createScaledBitmap(b, Math.round(w * k), Math.round(hh * k), true);
            File f = new File(MediaProvider.dir(ctx), "phone-art.jpg");
            FileOutputStream o = new FileOutputStream(f);
            b.compress(Bitmap.CompressFormat.JPEG, 85, o);
            o.close();
        } catch (Throwable ignored) { }
    }

    // ---------- the PC's playback (from MediaProvider) ----------

    /** The PC's latest report: JSON like {"title","artist","album","playing","position","duration","artId"} or {}. */
    public void fromPC(String json) {
        Now n = null;
        try {
            JSONObject j = new JSONObject(json);
            if (j.optString("title", "").length() > 0) {
                n = new Now();
                n.device = "pc";
                n.title = j.optString("title", "");
                n.artist = j.optString("artist", "");
                n.album = j.optString("album", "");
                n.playing = j.optBoolean("playing", false);
                n.positionMs = j.optLong("position", 0);
                n.durationMs = j.optLong("duration", 0);
                n.artId = j.optString("artId", "");
                n.at = System.currentTimeMillis();
                Now old = pc;
                if (old != null && old.artId.equals(n.artId) && old.art != null) n.art = old.art;
                else {
                    File f = new File(MediaProvider.dir(ctx), "pc-art-" + MediaProvider.safe(n.artId) + ".jpg");
                    if (f.isFile()) n.art = BitmapFactory.decodeFile(f.getPath());
                }
            }
        } catch (Throwable ignored) { }
        synchronized (this) { pc = n; pcHeard = System.currentTimeMillis(); }
        changed();
    }

    // ---------- what the screens show ----------

    /** The phone's playback, the PC's (if the PC was heard from lately), or null. Playing beats paused. */
    public synchronized Now phone() { return phone; }
    public synchronized Now pc() { return pc != null && System.currentTimeMillis() - pcHeard < 8000 ? pc : null; }
    public Now best(String prefer) {
        Now a = phone(), b = pc();
        if (a == null) return b;
        if (b == null) return a;
        if (a.playing != b.playing) return a.playing ? a : b;
        return "pc".equals(prefer) ? b : a;
    }

    /** Play, pause, toggle, next, prev, or seek:<ms>, on either device. */
    public void control(String device, String cmd) {
        if ("pc".equals(device)) {
            synchronized (this) { pcCmds.add(cmd); if (pcCmds.size() > 10) pcCmds.remove(0); }
            return;
        }
        MediaController c = controller;
        if (c == null) return;
        MediaController.TransportControls t = c.getTransportControls();
        PlaybackState s = c.getPlaybackState();
        boolean playing = s != null && s.getState() == PlaybackState.STATE_PLAYING;
        if ("play".equals(cmd) || ("toggle".equals(cmd) && !playing)) t.play();
        else if ("pause".equals(cmd) || "toggle".equals(cmd)) t.pause();
        else if ("next".equals(cmd)) t.skipToNext();
        else if ("prev".equals(cmd)) t.skipToPrevious();
        else if (cmd != null && cmd.startsWith("seek:")) {
            try { t.seekTo(Long.parseLong(cmd.substring(5))); } catch (Throwable ignored) { }
        }
    }

    /** For the PC: the phone's playback, whether the phone may be read at all, and the PC's waiting commands. */
    public String forPC() {
        JSONObject o = new JSONObject();
        try {
            o.put("allowed", allowed());
            Now n = phone();
            if (n != null) {
                JSONObject p = new JSONObject();
                p.put("title", n.title); p.put("artist", n.artist); p.put("album", n.album);
                p.put("playing", n.playing); p.put("position", n.position()); p.put("duration", n.durationMs);
                p.put("artId", n.art != null ? n.artId : "");
                o.put("phone", p);
            }
            JSONArray cmds = new JSONArray();
            synchronized (this) { for (String c : pcCmds) cmds.put(c); pcCmds.clear(); }
            o.put("cmds", cmds);
            o.put("at", System.currentTimeMillis());
        } catch (Throwable ignored) { }
        return o.toString();
    }

    public void watch(Runnable r) { synchronized (watchers) { if (!watchers.contains(r)) watchers.add(r); } }
    public void unwatch(Runnable r) { synchronized (watchers) { watchers.remove(r); } }
    private void changed() {
        final List<Runnable> copy;
        synchronized (watchers) { copy = new ArrayList<Runnable>(watchers); }
        h.post(new Runnable() { @Override public void run() { for (Runnable r : copy) { try { r.run(); } catch (Throwable ignored) { } } } });
    }

    private static String str(String s) { return s == null ? "" : s; }
}
