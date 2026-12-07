package com.caleb.focus;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.List;

/**
 * Files and pictures on the clipboard shared with the PC beside the phone.
 *   content://com.caleb.focus.clip/in/NAME  - copied on the PC; written here by the PC (adb "content write"), then
 *                                             put on the clipboard by ClipActivity so any app can paste it.
 *   content://com.caleb.focus.clip/out/NAME - copied on the phone; saved here by ClipActivity for the PC to read.
 * Only the PC's connection (adb, which holds DUMP) can use it directly; apps you paste into get access to just the
 * pasted file, from the clipboard.
 */
public class ClipProvider extends ContentProvider {
    static final String AUTH = "com.caleb.focus.clip";

    static File dir(Context c, String which) {
        File d = new File(c.getCacheDir(), "clip/" + which);
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    static Uri uri(String which, String name) {
        return new Uri.Builder().scheme("content").authority(AUTH).appendPath(which).appendPath(name).build();
    }

    static String mime(String name) {
        int dot = name.lastIndexOf('.');
        String ext = dot < 0 ? "" : name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return m != null ? m : "application/octet-stream";
    }

    /** A safe file name: no folders, nothing hidden. */
    static boolean okName(String n) {
        return n != null && n.length() > 0 && n.length() < 200 && n.indexOf('/') < 0 && n.indexOf('\\') < 0
                && !n.startsWith(".") && n.indexOf('\0') < 0;
    }

    private File fileFor(Uri u) throws FileNotFoundException {
        List<String> seg = u.getPathSegments();
        if (seg.size() != 2 || !("in".equals(seg.get(0)) || "out".equals(seg.get(0))) || !okName(seg.get(1))) {
            throw new FileNotFoundException(String.valueOf(u));
        }
        return new File(dir(getContext(), seg.get(0)), seg.get(1));
    }

    @Override public boolean onCreate() { return true; }

    @Override
    public String getType(Uri u) {
        List<String> seg = u.getPathSegments();
        return seg.isEmpty() ? null : mime(seg.get(seg.size() - 1));
    }

    @Override
    public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        File f = fileFor(u);
        if (mode.indexOf('w') >= 0) {
            if (!"in".equals(u.getPathSegments().get(0))) throw new FileNotFoundException("read only");
            return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_WRITE_ONLY | ParcelFileDescriptor.MODE_CREATE
                    | ParcelFileDescriptor.MODE_TRUNCATE);
        }
        if (!f.isFile()) throw new FileNotFoundException(f.getName());
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri u, String[] projection, String selection, String[] args, String sort) {
        File f;
        try { f = fileFor(u); } catch (FileNotFoundException e) { return null; }
        String[] cols = projection != null ? projection : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        MatrixCursor c = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = f.getName();
            else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = f.length();
        }
        c.addRow(row);
        return c;
    }

    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
}
