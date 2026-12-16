package com.caleb.focus;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;

/**
 * The music player's line to the PC beside the phone (over adb, which holds DUMP; nothing else can use it).
 *   content read  .../now.json            the phone's playback, and commands waiting for the PC
 *   content read  .../phone-art.jpg       the phone's album art
 *   content write .../pc-art-ID.jpg       the PC's album art
 *   content call  --method pc --arg JSON  what's playing on the PC
 *   content call  --method do --arg CMD   control the phone's YouTube Music (play, pause, toggle, next, prev, seek:ms)
 * And the photo wall's pictures (Wall):
 *   content read  .../wall.txt            the photos here, one name per line
 *   content write .../wall-NAME           a photo for the wall (NN_name~version.jpg)
 *   content call  --method wall_keep --arg "a|b|c"   the wall now: anything else here goes
 */
public class MediaProvider extends ContentProvider {
    static final String AUTH = "com.caleb.focus.media";

    static File dir(Context c) {
        File d = new File(c.getCacheDir(), "music");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** Letters, digits, dashes only (an art ID). */
    static String safe(String s) {
        StringBuilder b = new StringBuilder();
        if (s != null) for (int i = 0; i < s.length() && b.length() < 40; i++) {
            char ch = s.charAt(i);
            if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-') b.append(ch);
        }
        return b.toString();
    }

    @Override public boolean onCreate() {
        Music.get(getContext()).refresh();
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        String name = u.getLastPathSegment();
        if (name == null) throw new FileNotFoundException();
        Context c = getContext();
        if (mode.indexOf('w') >= 0 && name.startsWith("wall-")) {
            final String file = name.substring(5);
            if (!file.matches(Wall.NAME)) throw new FileNotFoundException(name);
            // written beside it first, so the wall never sees half a photo
            final File part = new File(Wall.dir(c), file + ".part"), done = new File(Wall.dir(c), file);
            try {
                return ParcelFileDescriptor.open(part, ParcelFileDescriptor.MODE_WRITE_ONLY | ParcelFileDescriptor.MODE_CREATE
                        | ParcelFileDescriptor.MODE_TRUNCATE, new android.os.Handler(android.os.Looper.getMainLooper()),
                        new ParcelFileDescriptor.OnCloseListener() {
                            @Override public void onClose(java.io.IOException e) {
                                if (e == null && part.length() > 100 && part.renameTo(done)) Wall.changed();
                                else //noinspection ResultOfMethodCallIgnored
                                    part.delete();
                            }
                        });
            } catch (java.io.IOException e) { throw new FileNotFoundException(e.getMessage()); }
        }
        if ("wall.txt".equals(name)) {
            File f = new File(dir(c), "wall.txt");
            try {
                FileOutputStream o = new FileOutputStream(f);
                o.write(Wall.list(c).getBytes("UTF-8"));
                o.close();
            } catch (Exception e) { throw new FileNotFoundException(e.getMessage()); }
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
        }
        if (mode.indexOf('w') >= 0) {
            if (!name.matches("pc-art-[A-Za-z0-9-]{1,40}\\.jpg")) throw new FileNotFoundException(name);
            // keep only the newest few
            File[] old = dir(c).listFiles();
            if (old != null) for (File f : old) {
                if (f.getName().startsWith("pc-art-") && System.currentTimeMillis() - f.lastModified() > 30 * 60000L) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            return ParcelFileDescriptor.open(new File(dir(c), name), ParcelFileDescriptor.MODE_WRITE_ONLY
                    | ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE);
        }
        if ("now.json".equals(name)) {
            File f = new File(dir(c), "now.json");
            try {
                FileOutputStream o = new FileOutputStream(f);
                o.write(Music.get(c).forPC().getBytes("UTF-8"));
                o.close();
            } catch (Exception e) { throw new FileNotFoundException(e.getMessage()); }
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
        }
        if ("phone-art.jpg".equals(name)) {
            File f = new File(dir(c), name);
            if (!f.isFile()) throw new FileNotFoundException(name);
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
        }
        throw new FileNotFoundException(name);
    }

    @Override
    public Bundle call(String method, String arg, Bundle extras) {
        Music m = Music.get(getContext());
        if ("pc".equals(method)) m.fromPC(arg == null ? "{}" : arg);
        else if ("do".equals(method) && arg != null) m.control("phone", arg);
        else if ("wall_keep".equals(method)) Wall.keep(getContext(), arg);
        Bundle b = new Bundle();
        b.putBoolean("ok", true);
        return b;
    }

    @Override public String getType(Uri u) { return null; }
    @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
}
