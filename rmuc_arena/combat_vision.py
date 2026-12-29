"""Render an agent's public, team-relative field observation to a tiny palette PNG.

Static geometry is rasterized once. Each frame overlays only the camera contacts
and the team's own robots. No spectator frames or cross-team camera state.
"""
import base64
import math
import struct
import zlib


_SCALE = 18
_W, _H = 28 * _SCALE, 15 * _SCALE
_PALETTE = bytes.fromhex("111922 202e3a 607180 37ce8b ff784d eaf6ff 559eff 000000 283848")
_DIGITS = {1: "26227", 3: "71717", 4: "55711", 6: "44757", 7: "71122"}


def _section(key, payload):
    return struct.pack(">I", len(payload)) + key + payload + struct.pack(">I", zlib.crc32(key + payload))


_HEADER = (b"\x89PNG\r\n\x1a\n" + _section(b"IHDR", struct.pack(">IIBBBBB", _W, _H, 8, 3, 0, 0, 0))
           + _section(b"PLTE", _PALETTE))


def _rect(pixels, x, y, width, height, color):
    x0, x1 = max(0, x), min(_W, x + width)
    if x1 <= x0:
        return
    row = bytes([color]) * (x1-x0)
    for k in range(max(0, y), min(_H, y + height)):
        start = k * (_W+1) + 1 + x0
        pixels[start:start+len(row)] = row


def _line(pixels, x, y, dx, dy, color):
    steps = max(1, round(max(abs(dx), abs(dy))))
    for i in range(steps + 1):
        _rect(pixels, round(x + dx*i/steps), round(y + dy*i/steps), 2, 2, color)


class FieldCamera:
    def __init__(self, obs):
        self.red = obs["team"] == "red"
        self.background = p = bytearray((_W+1) * _H)  # Each row starts with a zero PNG filter byte.
        for i in range(0, _W, _SCALE*2):
            _rect(p, i, 0, 1, _H, 1)
        for j in range(_H-1, -1, -_SCALE*2):
            _rect(p, 0, j, _W, 1, 1)
        for wall in obs["arena"]["obstacles"]:
            angle = wall.get("rotation", 0)
            w, h = wall["w"] * _SCALE, wall["h"] * _SCALE
            # Rust rotates around the centre of the unrotated bounds.
            x, y = self.xy(dict(x=wall["x"] + wall["w"]/2, y=wall["y"] + wall["h"]/2))
            dx, dy = math.cos(angle), -math.sin(angle)
            a, b = dx*w, dy*w
            c, d = -dy*h, dx*h
            if max(w,h) > 2:
                x, y = x - (a+c)/2, y - (b+d)/2
                for xx, yy, vx, vy in ((x,y,a,b),(x,y,c,d),(x+a,y+b,c,d),(x+c,y+d,a,b)):
                    _line(p, xx, yy, vx, vy, 2)

    def xy(self, obj):
        x, y = obj["x"], obj["y"]
        if not self.red:
            x, y = 28-x, 15-y
        return round(x*_SCALE), _H-1-round(y*_SCALE)

    def render(self, obs, slots):
        p = self.background.copy()
        for team, base in obs["bases"].items():
            color = 3 if team == obs["team"] else 4
            x, y = self.xy(base)
            _rect(p, x-14, y-14, 29, 29, color)
            _rect(p, x-11, y-11, 23, 23, 8)
            post = obs["outposts"][team]
            color = 3 if post.get("owner", team) == obs["team"] else 4
            if not post["hp"]:
                color = 2
            x, y = self.xy(post)
            for row in range(-13,14):
                radius = 13 - abs(row)
                _rect(p, x-radius, y+row, 2*radius+1, 1, color)
        for r in obs["robots"]:
            for drone in r.get("drones", []):
                if drone["state"] == "flying":
                    x, y = self.xy(drone)
                    _rect(p, x-3, y-3, 7, 7, 6)
        for drone in obs.get("enemy_drones", []):
            x, y = self.xy(drone)
            _rect(p, x-3, y-3, 7, 7, 4)
        for r in (*obs["enemies"], *obs["robots"]):
            if not r["alive"]:
                continue
            x, y = self.xy(r)
            own = r["team"] == obs["team"]
            color = 3 if own else 4
            if own and str(r["slot"]) in slots:
                _rect(p, x-10, y-11, 21, 23, 5)
            angle = r["aim"] + (0 if self.red else math.pi)
            _line(p, x, y, 18*math.cos(angle), -18*math.sin(angle), color)
            _rect(p, x-8, y-9, 17, 19, color)
            for row, mask in enumerate(_DIGITS[r["slot"]]):
                for col in range(3):
                    if int(mask) & (4 >> col):
                        _rect(p, x-4+col*3, y-7+row*3, 3, 3, 7)
        data = _HEADER + _section(b"IDAT", zlib.compress(p, 2)) + _section(b"IEND", b"")
        return "data:image/png;base64," + base64.b64encode(data).decode("ascii")
