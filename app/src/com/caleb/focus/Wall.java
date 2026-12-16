package com.caleb.focus;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The photo wall's pictures on the phone: the same ones as on the PC's wall, sent over by the PC beside the phone
 * (MediaProvider) into files/wall. Names are "NN_name~version.jpg": NN keeps the PC's order, and the version
 * changes when the photo does, so the PC knows what's here without sending anything twice.
 */
final class Wall {
    private Wall() { }

    static final String NAME = "[0-9]{2,3}_[A-Za-z0-9_-]{1,60}~[0-9]{1,15}\\.jpg";
    private static final List<Runnable> listeners = new ArrayList<>();
    private static final Handler main = new Handler(Looper.getMainLooper());

    static File dir(Context c) {
        File d = new File(c.getFilesDir(), "wall");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** The photos, in the PC's order. */
    static List<File> photos(Context c) {
        File[] fs = dir(c).listFiles();
        List<File> out = new ArrayList<>();
        if (fs == null) return out;
        Arrays.sort(fs);
        for (File f : fs) if (f.isFile() && f.getName().matches(NAME) && f.length() > 100) out.add(f);
        return out;
    }

    /** What's here, one name per line (the PC reads this to see what to send). */
    static String list(Context c) {
        StringBuilder b = new StringBuilder();
        for (File f : photos(c)) b.append(f.getName()).append('\n');
        return b.toString();
    }

    /** Keeps only these (the PC's wall now), and lets the wall know. */
    static void keep(Context c, String names) {
        List<String> want = Arrays.asList((names == null ? "" : names).split("\\|"));
        File[] fs = dir(c).listFiles();
        boolean gone = false;
        if (fs != null) for (File f : fs) {
            boolean partial = f.getName().endsWith(".part") && System.currentTimeMillis() - f.lastModified() > 10 * 60000L;
            if ((f.getName().matches(NAME) && !want.contains(f.getName())) || partial) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                gone = true;
            }
        }
        if (gone) changed();
    }

    static void listen(Runnable r) { synchronized (listeners) { if (!listeners.contains(r)) listeners.add(r); } }
    static void unlisten(Runnable r) { synchronized (listeners) { listeners.remove(r); } }

    /** A photo came or went: tell the wall (on the main thread, a moment later so a batch lands at once). */
    static void changed() {
        main.removeCallbacks(fire);
        main.postDelayed(fire, 400);
    }
    private static final Runnable fire = new Runnable() {
        @Override public void run() {
            List<Runnable> ls;
            synchronized (listeners) { ls = new ArrayList<>(listeners); }
            for (Runnable r : ls) r.run();
        }
    };
}
