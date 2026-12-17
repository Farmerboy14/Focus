#!/usr/bin/env python3
# The mouse and keyboard crossing over to the phone beside the screen, on Linux (X11).
# The same job, and the same lines in and out, as the Windows helper inside phonemouse.js:
#
#   out:  ready | nohook
#         enter <0..1 how far down the strip>     leave <edge|quiet|asked|off|closed|gone|drag>
#         m <dx> <dy>    b <buttons>    w <delta>    h <delta>    k <windows key code> <ext 0|1> <d|u>
#         clipinfo <change count> <files> <picture> <text> <private>
#         pressed <0|1>    held <0|1>    drag up
#   in:   zone <side> <edgeX> <y1> <y2> <cx> <cy> <phoneW>   arm <1|0>   alive   leave
#         clipinfo   press <x> <y>   held   seams ... (monitors aren't lined up on Linux yet: ignored)
#
# How: XInput2 raw motion says the mouse moved even when it can't go further, so pushing against the edge
# is seen. Crossing over grabs the pointer (with an empty cursor) and the keyboard, so nothing reaches the
# laptop; the pointer is kept near the middle and its moves are passed on. If this helper dies, X lets go
# of both grabs on its own, so the mouse and keyboard can never stay taken.
import os
import select
import sys
import time

try:
    from Xlib import X, display, error
    from Xlib.ext import xinput, xfixes, xtest  # noqa: F401  (loading them registers their events)
except Exception as e:  # python3-xlib missing
    sys.stdout.write('nohook\n')
    sys.stdout.flush()
    sys.stderr.write('python3-xlib is needed: %s\n' % e)
    sys.exit(1)

OWNER = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 0

# Linux key codes (X keycode minus 8) to the Windows key codes phonebridge.js already understands.
VK = {
    1: 0x1B, 11: 0x30, 12: 0xBD, 13: 0xBB, 14: 0x08, 15: 0x09, 26: 0xDB, 27: 0xDD, 28: 0x0D, 29: 0xA2,
    39: 0xBA, 40: 0xDE, 41: 0xC0, 42: 0xA0, 43: 0xDC, 51: 0xBC, 52: 0xBE, 53: 0xBF, 54: 0xA1, 55: 0x6A,
    56: 0xA4, 57: 0x20, 58: 0x14, 69: 0x90, 70: 0x91, 71: 0x67, 72: 0x68, 73: 0x69, 74: 0x6D, 75: 0x64,
    76: 0x65, 77: 0x66, 78: 0x6B, 79: 0x61, 80: 0x62, 81: 0x63, 82: 0x60, 83: 0x6E, 86: 0xE2, 87: 0x7A,
    88: 0x7B, 97: 0xA3, 98: 0x6F, 99: 0x2C, 100: 0xA5, 102: 0x24, 103: 0x26, 104: 0x21, 105: 0x25,
    106: 0x27, 107: 0x23, 108: 0x28, 109: 0x22, 110: 0x2D, 111: 0x2E, 119: 0x13, 125: 0x5B, 126: 0x5C,
    127: 0x5D,
}
for i, c in enumerate('1234567890'[:9]):
    VK[2 + i] = 0x31 + i
for i, c in enumerate('QWERTYUIOP'):
    VK[16 + i] = ord(c)
for i, c in enumerate('ASDFGHJKL'):
    VK[30 + i] = ord(c)
for i, c in enumerate('ZXCVBNM'):
    VK[44 + i] = ord(c)
for i in range(10):
    VK[59 + i] = 0x70 + i          # F1-F10
KP_ENTER = 96                       # the number pad's Enter: Enter with the "extended" flag

# X buttons to the bits Windows uses (left 1, right 2, middle 4, back 8, forward 16).
BUTTON_BIT = {1: 1, 3: 2, 2: 4, 8: 8, 9: 16}


def say(line):
    try:
        sys.stdout.write(line + '\n')
        sys.stdout.flush()
    except Exception:
        os._exit(0)                 # Focus is gone


def now():
    return time.monotonic()


class Helper:
    def __init__(self):
        self.d = display.Display()
        self.root = self.d.screen().root
        self.armed = False
        self.captured = False
        self.side = 'right'
        self.edge_x = self.y1 = self.y2 = self.cx = self.cy = 0
        self.phone_w = 1280
        self.have_zone = False
        self.pushes = 0
        self.last_push = 0.0
        self.buttons = 0
        self.vx = 0.0
        self.over = 0.0
        self.entry_y = 0
        self.last_alive = 0.0
        self.drag_held = False
        self.last_x = self.last_y = 0
        self.warping = False
        self.queue = []
        self.inbuf = b''
        # the clipboard
        self.clip_seq = 0
        self.clip = (0, 0, 0, 0)     # files, picture, text, private
        self.clip_asked = 0.0

        # an empty cursor, for while the pointer is on the phone
        pix = self.root.create_pixmap(1, 1, 1)
        gc = pix.create_gc(foreground=0, background=0)
        pix.fill_rectangle(gc, 0, 0, 1, 1)
        self.blank = pix.create_cursor(pix, (0, 0, 0), (0, 0, 0), 0, 0)
        gc.free()

        # raw motion and button releases, wherever they happen
        self.xi_opcode = self.d.query_extension('XInputExtension').major_opcode
        self.d.xinput_query_version()
        self.root.xinput_select_events([(xinput.AllMasterDevices, xinput.RawMotionMask | xinput.RawButtonReleaseMask)])

        # a window of our own to ask the clipboard's owner what it holds
        self.win = self.root.create_window(-10, -10, 1, 1, 0, X.CopyFromParent, X.InputOnly)
        self.A_CLIPBOARD = self.d.intern_atom('CLIPBOARD')
        self.A_TARGETS = self.d.intern_atom('TARGETS')
        self.A_PROP = self.d.intern_atom('FOCUS_CLIP_TARGETS')
        self.have_xfixes = False
        self.xfixes_event = -1
        try:
            if self.d.has_extension("XFIXES"):
                self.xfixes_event = self.d.query_extension("XFIXES").first_event + xfixes.XFixesSelectionNotify
                self.d.xfixes_query_version()
                self.d.xfixes_select_selection_input(self.win, self.A_CLIPBOARD, xfixes.XFixesSetSelectionOwnerNotifyMask)
                self.have_xfixes = True
        except Exception:
            pass
        self.d.sync()
        self.ask_targets()          # what's there already

    # ---------- the pointer ----------

    def pointer(self):
        q = self.root.query_pointer()
        return q.root_x, q.root_y, q.mask

    def enter(self, y):
        try:
            g = self.root.grab_pointer(False, X.ButtonPressMask | X.ButtonReleaseMask | X.PointerMotionMask,
                                       X.GrabModeAsync, X.GrabModeAsync, X.NONE, self.blank, X.CurrentTime)
            if g != X.GrabSuccess:
                return False        # a menu or another program holds the mouse just now: try again on the next push
            k = self.root.grab_keyboard(False, X.GrabModeAsync, X.GrabModeAsync, X.CurrentTime)
            if k != X.GrabSuccess:
                self.d.ungrab_pointer(X.CurrentTime)
                self.d.flush()
                return False
        except Exception:
            return False
        self.captured = True
        self.vx = 0.0
        self.over = 0.0
        self.entry_y = y
        self.buttons = 0
        self.drag_held = False
        self.last_alive = now()
        self.last_x, self.last_y = self.pointer()[:2]
        self.center()
        f = (y - self.y1) / float(self.y2 - self.y1) if self.y2 > self.y1 else 0.5
        say('enter %.3f' % max(0.0, min(1.0, f)))
        return True

    def center(self):
        self.warping = True
        self.root.warp_pointer(self.cx, self.cy)
        self.d.flush()

    def leave(self, why):
        if not self.captured:
            return
        self.captured = False
        self.pushes = 0
        try:
            x = self.edge_x - 4 if self.side == 'right' else self.edge_x + 4
            self.root.warp_pointer(x, max(self.y1, min(self.y2, self.entry_y)))
            self.d.ungrab_keyboard(X.CurrentTime)
            self.d.ungrab_pointer(X.CurrentTime)
            self.d.flush()
        except Exception:
            pass
        # Pushed back off the phone with the left button held: something is being dragged off the phone.
        if why == 'edge' and (self.buttons & 1):
            self.drag_held = True
            self.buttons = 0
            say('leave drag')
            return
        self.buttons = 0
        say('leave ' + why)

    def press(self, x, y):
        """Still holding the button after dragging off the phone: press it here too, so the drag carries on."""
        if not self.drag_held:
            say('pressed 0')
            return
        try:
            self.root.warp_pointer(x, y)
            xtest.fake_input(self.d, X.ButtonPress, 1)
            self.d.flush()
            say('pressed 1')
        except Exception:
            say('pressed 0')

    # ---------- events ----------

    def on_raw_motion(self):
        """The mouse moved (not on the phone): is it being pushed against the edge beside the phone?"""
        if not self.armed or not self.have_zone:
            return
        x, y, mask = self.pointer()
        if mask & (X.Button1Mask | X.Button2Mask | X.Button3Mask):
            self.pushes = 0
            return
        at_edge = x >= self.edge_x - 1 if self.side == 'right' else x <= self.edge_x + 1
        if at_edge and self.y1 <= y <= self.y2:
            # a push: several moves in a row against the edge (just touching it, say for a scrollbar, isn't one)
            t = now()
            self.pushes = self.pushes + 1 if t - self.last_push < 0.25 else 1
            self.last_push = t
            if self.pushes >= 4:
                self.pushes = 0
                self.enter(y)
        else:
            self.pushes = 0

    def on_motion(self, ev):
        x, y = ev.root_x, ev.root_y
        if self.warping and x == self.cx and y == self.cy:
            # our own move back to the middle: from here on, moves are measured from the middle
            self.warping = False
            self.last_x, self.last_y = x, y
            return
        dx, dy = x - self.last_x, y - self.last_y
        self.last_x, self.last_y = x, y
        if dx == 0 and dy == 0:
            return
        # where the phone's pointer is across its screen, to know when you've pushed back off its edge
        toward = -dx if self.side == 'right' else dx          # toward the laptop
        self.vx -= toward
        if self.vx < 0:
            self.over += -self.vx
            self.vx = 0.0
            if self.over > 90:
                self.leave('edge')
                return
        else:
            self.over = 0.0
        if self.vx > self.phone_w:
            self.vx = float(self.phone_w)
        say('m %d %d' % (dx, dy))
        # keep the hidden pointer away from the screen's edges, where it would stop
        if not self.warping and (abs(x - self.cx) > 200 or abs(y - self.cy) > 200):
            self.center()

    def on_button(self, ev, press):
        b = ev.detail
        if b in BUTTON_BIT:
            bit = BUTTON_BIT[b]
            self.buttons = (self.buttons | bit) if press else (self.buttons & ~bit)
            say('b %d' % self.buttons)
        elif press and b == 4:
            say('w 120')
        elif press and b == 5:
            say('w -120')
        elif press and b == 6:
            say('h -120')
        elif press and b == 7:
            say('h 120')

    def on_key(self, ev, press):
        code = ev.detail - 8
        if code == KP_ENTER:
            say('k %d 1 %s' % (0x0D, 'd' if press else 'u'))
            return
        vk = VK.get(code)
        if vk is not None:
            say('k %d 0 %s' % (vk, 'd' if press else 'u'))

    def next_event(self):
        if self.queue:
            return self.queue.pop(0)
        return self.d.next_event()

    def peek_event(self):
        if not self.queue:
            if not self.d.pending_events():
                self.d.sync()
            if not self.d.pending_events():
                return None
            self.queue.append(self.d.next_event())
        return self.queue[0]

    def pump(self):
        while self.queue or self.d.pending_events():
            ev = self.next_event()
            t = ev.type
            if t == 35 and getattr(ev, 'extension', None) == self.xi_opcode:  # 35: GenericEvent (XInput2)
                if ev.evtype == xinput.RawMotion:
                    if not self.captured:
                        self.on_raw_motion()
                elif ev.evtype == xinput.RawButtonRelease:
                    if self.drag_held and not self.captured:
                        self.drag_held = False
                        say('drag up')
            elif t == X.MotionNotify:
                if self.captured:
                    self.on_motion(ev)
            elif t == X.ButtonPress or t == X.ButtonRelease:
                if self.captured:
                    self.on_button(ev, t == X.ButtonPress)
            elif t == X.KeyPress:
                if self.captured:
                    self.on_key(ev, True)
            elif t == X.KeyRelease:
                if self.captured:
                    # a held key repeats as release-then-press at the same instant: that isn't a real release
                    nx = self.peek_event()
                    if nx is not None and nx.type == X.KeyPress and nx.detail == ev.detail and nx.time == ev.time:
                        self.queue.pop(0)
                    else:
                        self.on_key(ev, False)
            elif t == X.SelectionNotify:
                self.on_targets(ev)
            elif self.have_xfixes and t == self.xfixes_event and getattr(ev, "sub_code", None) == xfixes.XFixesSetSelectionOwnerNotify:
                self.ask_targets()

    # ---------- the clipboard ----------

    def ask_targets(self):
        try:
            self.win.convert_selection(self.A_CLIPBOARD, self.A_TARGETS, self.A_PROP, X.CurrentTime)
            self.d.flush()
            self.clip_asked = now()
        except Exception:
            pass

    def on_targets(self, ev):
        if ev.selection != self.A_CLIPBOARD:
            return
        self.clip_asked = 0.0
        names = []
        if ev.property != X.NONE:
            try:
                p = self.win.get_full_property(self.A_PROP, X.AnyPropertyType)
                if p is not None:
                    for a in p.value:
                        try:
                            names.append(self.d.get_atom_name(a))
                        except Exception:
                            pass
                self.win.delete_property(self.A_PROP)
            except Exception:
                pass
        low = [n.lower() for n in names]
        files = 1 if 'text/uri-list' in low else 0
        image = 1 if any(n.startswith('image/') for n in low) else 0
        text = 1 if any(n in ('utf8_string', 'string', 'text', 'text/plain', 'text/plain;charset=utf-8') for n in low) else 0
        # password managers mark their copies with this, to be kept out of clipboard history
        private = 1 if 'x-kde-passwordmanagerhint' in low else 0
        self.clip = (files, image, text, private)
        self.clip_seq += 1

    def clipinfo(self):
        say('clipinfo %d %d %d %d %d' % ((self.clip_seq,) + self.clip))

    # ---------- commands from Focus ----------

    def command(self, line):
        p = line.strip().split(' ')
        try:
            if p[0] == 'zone' and len(p) >= 8:
                self.side = p[1]
                self.edge_x, self.y1, self.y2, self.cx, self.cy, self.phone_w = [int(v) for v in p[2:8]]
                self.have_zone = True
            elif p[0] == 'arm':
                self.armed = len(p) > 1 and p[1] == '1'
                if not self.armed:
                    self.leave('off')
            elif p[0] == 'clipinfo':
                self.clipinfo()
            elif p[0] == 'press' and len(p) >= 3:
                self.press(int(p[1]), int(p[2]))
            elif p[0] == 'held':
                say('held %d' % (1 if self.drag_held else 0))
            elif p[0] == 'alive':
                self.last_alive = now()
            elif p[0] == 'leave':
                self.leave('asked')
        except Exception:
            pass

    def read_commands(self):
        """False when Focus has closed its end."""
        try:
            chunk = os.read(0, 65536)
        except BlockingIOError:
            return True
        except Exception:
            return False
        if not chunk:
            return False
        self.inbuf += chunk
        while b'\n' in self.inbuf:
            line, self.inbuf = self.inbuf.split(b'\n', 1)
            self.command(line.decode('utf-8', 'replace'))
        return True

    def owner_alive(self):
        if not OWNER:
            return True
        try:
            os.kill(OWNER, 0)
            return True
        except ProcessLookupError:
            return False
        except Exception:
            return True

    def run(self):
        say('ready')
        xfd = self.d.fileno()
        last_check = now()
        while True:
            self.pump()
            self.d.flush()
            try:
                r, _, _ = select.select([xfd, 0], [], [], 0.25)
            except InterruptedError:
                r = []
            if 0 in r and not self.read_commands():
                self.leave('closed')
                return
            t = now()
            if self.captured and t - self.last_alive > 3.0:
                self.leave('quiet')              # Focus has gone quiet: give the mouse back
            if self.clip_asked and t - self.clip_asked > 1.0:
                self.clip_asked = 0.0            # the clipboard's owner didn't answer
            if t - last_check > 0.5:
                last_check = t
                if not self.owner_alive():
                    self.leave('gone')
                    return


def main():
    try:
        h = Helper()
    except Exception as e:
        say('nohook')
        sys.stderr.write('could not watch the mouse: %s\n' % e)
        return 1
    try:
        h.run()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            h.leave('closed')
            h.d.close()
        except Exception:
            pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
