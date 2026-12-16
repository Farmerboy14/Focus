package com.caleb.focus;

import java.util.ArrayList;
import java.util.List;

/**
 * Where the photos go on the wall: the same arrangement as the PC's (photowall.js), in plain Java so it can be
 * tested off the phone. Prints all have the same photo height (like real prints), in rows of about equal width,
 * each nudged and turned a little; the same photos in the same space always land in the same places.
 */
public final class WallLayout {
    private WallLayout() { }

    static final float PAD = 0.045f;    // a print's white border, as a share of the photo's height
    static final float CHIN = 0.17f;    // an instant print's deeper bottom border

    /** One print: its box before it's turned (x, y, w, h), the photo in it (pad, ph), and how it's held up. */
    public static final class Place {
        public String id;
        public float x, y, w, h, ph, pad, rot, at, tape;
        public boolean instant, pinned;
        public int pin;          // 0 brass, 1 red, 2 ivory, 3 brass, 4 sage
    }

    static int hash(String s) {
        int h = 0x811C9DC5;
        for (int i = 0; i < s.length(); i++) { h ^= s.charAt(i); h *= 16777619; }
        return h;
    }

    /** xorshift32, as in photowall.js: 0 <= next() < 1. */
    static final class Rng {
        int s;
        Rng(int seed) { s = seed == 0 ? 0x9E3779B9 : seed; }
        float next() {
            s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
            return (float) ((s & 0xFFFFFFFFL) / 4294967296.0);
        }
    }

    private interface Rows { void each(int[] counts); }

    private static void compositions(int n, int r, Rows cb) {
        int[] runs = new int[r];
        rec(n, r, 0, 0, runs, cb);
    }
    private static void rec(int n, int r, int depth, int start, int[] runs, Rows cb) {
        int left = r - depth;
        if (left == 1) { runs[depth] = n - start; cb.each(runs.clone()); return; }
        for (int k = 1; k <= n - start - (left - 1); k++) { runs[depth] = k; rec(n, r, depth + 1, start + k, runs, cb); }
    }
    private static int[] greedy(float[] widths, int r) {
        float total = 0;
        for (float w : widths) total += w;
        float target = total / r, w = 0;
        List<Integer> out = new ArrayList<>();
        int c = 0;
        for (int i = 0; i < widths.length; i++) {
            int rowsLeft = r - out.size(), left = widths.length - i;
            if (c > 0 && (w + widths[i] / 2 > target || left < rowsLeft) && out.size() < r - 1) { out.add(c); c = 0; w = 0; }
            c++; w += widths[i];
        }
        out.add(c);
        int[] a = new int[out.size()];
        for (int i = 0; i < a.length; i++) a[i] = out.get(i);
        return a;
    }

    /**
     * ids and aspects (width / height) of the photos, and the space for them (px). Returns one place per photo,
     * in the same order, or an empty list if there's no room.
     */
    public static List<Place> layout(final String[] ids, final float[] aspects, final float fx, final float fy, final float fw, final float fh) {
        final int n = ids.length;
        List<Place> none = new ArrayList<>();
        if (n == 0 || !(fw > 60) || !(fh > 60)) return none;
        final boolean[] instant = new boolean[n];
        for (int i = 0; i < n; i++) instant[i] = Integer.remainderUnsigned(hash(ids[i] + "k"), 3) != 0;
        final float gx = Math.max(10, fw * 0.03f), gy = Math.max(10, fh * 0.022f);
        final float[] uw = new float[n], uh = new float[n];
        for (int i = 0; i < n; i++) { uw[i] = aspects[i] + 2 * PAD; uh[i] = 1 + PAD + (instant[i] ? CHIN : PAD); }

        final Object[] best = new Object[3];   // score (Float), ph (Float), counts (int[])
        Rows tryRows = new Rows() {
            @Override public void each(int[] counts) {
                int i = 0;
                float ph = Float.MAX_VALUE, tall = 0, wMax = 0, wMin = Float.MAX_VALUE;
                for (int c : counts) {
                    float w = 0, h = 0;
                    for (int k = 0; k < c; k++, i++) { w += uw[i]; h = Math.max(h, uh[i]); }
                    ph = Math.min(ph, (fw - gx * (c + 1)) / w);
                    tall += h;
                    wMax = Math.max(wMax, w); wMin = Math.min(wMin, w);
                }
                ph = Math.min(ph, (fh - gy * (counts.length + 1)) / (tall - (counts.length - 1) * CHIN * 0.5f));
                if (!(ph > 0)) return;
                float score = (float) (ph / Math.pow(wMax / wMin, 0.12));
                if (best[0] == null || score > (Float) best[0]) { best[0] = score; best[1] = ph; best[2] = counts; }
            }
        };
        for (int r = 1; r <= Math.min(n, 7); r++) {
            if (n <= 14) compositions(n, r, tryRows); else tryRows.each(greedy(uw, r));
        }
        if (best[0] == null) return none;

        StringBuilder all = new StringBuilder();
        for (String id : ids) all.append(id).append('|');
        Rng R = new Rng(hash(all.toString() + Math.round(fw) + "x" + Math.round(fh)));
        int[] counts = (int[]) best[2];
        float ph = (Float) best[1] * 0.95f;
        float[] rowH = new float[counts.length];
        float sumH = 0;
        int i0 = 0;
        for (int r = 0; r < counts.length; r++) {
            float h = 0;
            for (int k = 0; k < counts[r]; k++) h = Math.max(h, uh[i0 + k]);
            i0 += counts[r];
            rowH[r] = h * ph; sumH += rowH[r];
        }
        float gapY = (fh - sumH) / (counts.length + 1);
        Place[] out = new Place[n];
        float y = fy + gapY;
        int flip = R.next() < 0.5f ? 1 : -1;
        int i = 0;
        for (int r = 0; r < counts.length; r++) {
            float sumW = 0;
            for (int k = 0; k < counts[r]; k++) sumW += uw[i + k] * ph;
            float gapX = (fw - sumW) / (counts[r] + 1);
            float x = fx + gapX + (R.next() - 0.5f) * gapX * 0.5f * (r % 2 == 1 ? 1 : -1);
            for (int k = 0; k < counts[r]; k++, i++) {
                float s = 0.94f + R.next() * 0.1f;
                float pph = ph * s, w = uw[i] * pph, h = uh[i] * pph, width = uw[i] * ph;
                float cx = x + width / 2 + (R.next() - 0.5f) * gapX * 0.45f;
                float cy = y + rowH[r] / 2 + (R.next() - 0.5f) * gapY * 0.7f;
                flip = R.next() < 0.78f ? -flip : flip;
                float rot = flip * (0.8f + R.next() * 3.4f);
                double t = Math.abs(rot) * Math.PI / 180;
                float hw = (float) ((w * Math.cos(t) + h * Math.sin(t)) / 2) + 4, hh = (float) ((w * Math.sin(t) + h * Math.cos(t)) / 2) + 10;
                cx = Math.max(fx + hw, Math.min(fx + fw - hw, cx));
                cy = Math.max(fy + hh, Math.min(fy + fh - hh, cy));
                Place q = new Place();
                q.id = ids[i]; q.x = cx - w / 2; q.y = cy - h / 2; q.w = w; q.h = h; q.ph = pph; q.pad = PAD * pph;
                q.instant = instant[i]; q.rot = Math.round(rot * 100) / 100f;
                q.pinned = R.next() < 0.64f; q.pin = (int) (R.next() * 5); q.at = 0.42f + R.next() * 0.16f; q.tape = (R.next() - 0.5f) * 9;
                out[i] = q;
                x += width + gapX;
            }
            y += rowH[r] + gapY;
        }
        List<Place> list = new ArrayList<>();
        for (Place q : out) list.add(q);
        return list;
    }
}
