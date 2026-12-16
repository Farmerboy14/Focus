import com.caleb.focus.WallLayout;
import java.util.List;

/** The phone wall's layout: every print inside its space (whole, even turned), the same every time. Plain Java. */
public class WallLayoutTest {
    static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }
    static void inside(List<WallLayout.Place> ps, float fx, float fy, float fw, float fh) {
        for (WallLayout.Place q : ps) {
            double t = Math.toRadians(q.rot);
            float cx = q.x + q.w / 2, cy = q.y + q.h / 2;
            for (int sx = -1; sx <= 1; sx += 2) for (int sy = -1; sy <= 1; sy += 2) {
                double dx = sx * q.w / 2, dy = sy * q.h / 2;
                double x = cx + dx * Math.cos(t) - dy * Math.sin(t), y = cy + dx * Math.sin(t) + dy * Math.cos(t);
                check(x >= fx - 0.5 && x <= fx + fw + 0.5 && y >= fy - 0.5 && y <= fy + fh + 0.5, q.id + " pokes out: " + x + "," + y);
            }
            check(Math.abs(q.rot) <= 4.3f, q.id + " turned too far " + q.rot);
            check(q.ph > 0 && q.ph < q.h && q.pad > 0, q.id + " has no photo");
        }
    }
    public static void main(String[] a) {
        float[] as = {4 / 3f, 0.8f, 2 / 3f, 0.75f, 0.8f, 0.87f, 0.75f, 2 / 3f, 2 / 3f, 0.75f};
        String[] ids = new String[10];
        for (int i = 0; i < 10; i++) ids[i] = String.format("%02d_%02d~1765000000%d.jpg", i, i + 1, i);
        // a Pixel 10 Pro: 1280 x 2856 px, bars at the top and bottom
        float fx = 49, fy = 150 + 63, fw = 1280 - 98, fh = 2856 - fy - 72 - 77;
        List<WallLayout.Place> ps = WallLayout.layout(ids, as, fx, fy, fw, fh);
        check(ps.size() == 10, "10 prints, got " + ps.size());
        inside(ps, fx, fy, fw, fh);
        float small = Float.MAX_VALUE;
        for (WallLayout.Place q : ps) small = Math.min(small, q.ph);
        check(small > 2856 / 9f, "big enough to see: smallest photo " + small + "px tall");
        List<WallLayout.Place> again = WallLayout.layout(ids, as, fx, fy, fw, fh);
        for (int i = 0; i < 10; i++) check(again.get(i).x == ps.get(i).x && again.get(i).rot == ps.get(i).rot, "steady");
        int pins = 0;
        for (WallLayout.Place q : ps) if (q.pinned) pins++;
        check(pins > 0 && pins < 10, "a mix of pins and tape: " + pins + " pinned");
        // no two photos cover each other's middles
        for (int i = 0; i < 10; i++) for (int j = i + 1; j < 10; j++) {
            WallLayout.Place p = ps.get(i), q = ps.get(j);
            float ax = p.x + p.w / 2, ay = p.y + p.pad + p.ph / 2, bx = q.x + q.w / 2, by = q.y + q.pad + q.ph / 2;
            check(!(Math.abs(ax - bx) < (p.w + q.w) / 4 && Math.abs(ay - by) < (p.ph + q.ph) / 4), p.id + " covers " + q.id);
        }
        // one, many, none
        inside(WallLayout.layout(new String[]{"00_a~1.jpg"}, new float[]{0.75f}, fx, fy, fw, fh), fx, fy, fw, fh);
        String[] many = new String[30]; float[] ma = new float[30];
        for (int i = 0; i < 30; i++) { many[i] = String.format("%02d_x~%d.jpg", i, i); ma[i] = as[i % 10]; }
        List<WallLayout.Place> m = WallLayout.layout(many, ma, fx, fy, fw, fh);
        check(m.size() == 30, "30 prints");
        inside(m, fx, fy, fw, fh);
        check(WallLayout.layout(new String[0], new float[0], fx, fy, fw, fh).isEmpty(), "no photos, no prints");
        check(WallLayout.layout(ids, as, 0, 0, 20, 20).isEmpty(), "no room, no prints");
        StringBuilder sz = new StringBuilder();
        for (WallLayout.Place q : ps) sz.append(Math.round(q.ph)).append(q.pinned ? "p " : "t ");
        System.out.println("phone wall layout: ok (" + sz.toString().trim() + ")");
    }
}
