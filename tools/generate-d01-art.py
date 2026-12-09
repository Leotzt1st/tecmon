from pathlib import Path
import math
import random
import struct
import zlib


def image(width, height, color):
    return [[color for _ in range(width)] for _ in range(height)]


def rect(pixels, x, y, w, h, color):
    for j in range(max(y, 0), min(y + h, len(pixels))):
        for i in range(max(x, 0), min(x + w, len(pixels[j]))):
            pixels[j][i] = color


def polygon(pixels, points, color):
    for y in range(min(p[1] for p in points), max(p[1] for p in points)):
        edges = []
        for (x1, y1), (x2, y2) in zip(points, points[1:] + points[:1]):
            if min(y1, y2) <= y < max(y1, y2):
                edges.append(int(x1 + (y - y1) * (x2 - x1) / (y2 - y1)))
        edges.sort()
        for a, b in zip(edges[::2], edges[1::2]):
            rect(pixels, a, y, b - a + 1, 1, color)


def png(path, pixels):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(bytes([0, *(c for pixel in row for c in pixel)]) for row in pixels)
    header = struct.pack(">IIBBBBB", len(pixels[0]), len(pixels), 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) +
                     chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def tree(pixels, x, y, h, shade, highlight):
    rect(pixels, x, y - h + 2, max(1, h // 12), h, shade)
    for step in (0, 1, 2):
        tip = y - h + step * h // 5
        bottom = tip + h // 2 + 1
        radius = h * (5 + step) // 32
        polygon(pixels, [(x, tip), (x - radius, bottom), (x + radius, bottom)], shade)
        rect(pixels, x - radius // 2, bottom - 1, max(1, radius // 2), 1, highlight)


def landscape():
    rng = random.Random(21)
    w, h = 240, 160
    pixels = image(w, h, (20, 36, 56))
    sky = [(22, 37, 60), (29, 50, 73), (39, 66, 86), (52, 85, 96), (69, 104, 109), (93, 127, 117), (119, 146, 129)]
    for y in range(0, 100):
        rect(pixels, 0, y, w, 1, sky[min(len(sky) - 1, y // 13)])
    for _ in range(52):
        x, y = rng.randrange(w), rng.randrange(5, 70)
        rect(pixels, x, y, 1, 1, rng.choice([(89, 130, 135), (137, 161, 144), (104, 147, 145)]))
    for cx, cy, radius, color in [(176, 54, 29, (92, 123, 120)), (176, 54, 23, (166, 164, 117)), (176, 54, 19, (232, 193, 130))]:
        for y in range(cy - radius, cy + radius + 1):
            dx = math.isqrt(max(0, radius * radius - (y - cy)**2))
            rect(pixels, cx - dx, y, dx * 2 + 1, 1, color)
    for x, y, width in [(23, 47, 44), (95, 67, 40), (150, 81, 65), (202, 73, 25), (5, 75, 50)]:
        for i in range(3):
            rect(pixels, x + 4 * i, y + i * 2, width - 9 * i, 1, (109, 144, 137))
    polygon(pixels, [(0,104),(21,95),(42,83),(58,70),(76,85),(90,93),(116,73),(137,87),(160,95),(183,85),(209,67),(239,92),(239,160),(0,160)], (57,89,103))
    polygon(pixels, [(20,96),(58,70),(76,85),(57,78),(42,91)], (85,116,120))
    polygon(pixels, [(171,92),(209,67),(229,84),(208,76),(195,85)], (86,122,121))
    polygon(pixels, [(0,107),(24,108),(45,99),(69,105),(93,91),(107,96),(125,113),(149,102),(175,106),(201,92),(220,98),(239,97),(239,160),(0,160)], (43,77,83))
    polygon(pixels, [(0,125),(45,119),(72,129),(106,116),(150,118),(201,113),(239,102),(239,160),(0,160)], (32,62,68))
    for x in range(0,242,4):
        y = int(130 + 7 * math.sin(x / 22)) + rng.randint(-3, 1)
        tree(pixels, x, y, rng.randint(7,22), (29,65,69), (55,100,93))
    polygon(pixels, [(111,160),(118,142),(130,137),(135,132),(149,128),(154,118),(166,116),(179,109),(195,110),(204,117),(221,116),(232,107),(239,103),(239,160)], (23,48,56))
    polygon(pixels, [(117,160),(135,139),(147,136),(159,126),(174,124),(186,115),(197,112),(207,120),(199,123),(177,127),(169,136),(158,136),(146,149),(136,153),(134,160)], (62,97,81))
    polygon(pixels, [(126,160),(146,141),(165,137),(177,129),(198,124),(203,120),(196,117),(181,124),(164,130),(154,132),(144,138)], (144,143,94))
    for x in list(range(-3,58,8))+list(range(219,247,6)):
        tree(pixels,x,161,rng.randint(22,51),(13,32,46),(35,76,72))
    for dx in (0,21):
        x=177+dx
        rect(pixels,x,95,9,23,(29,53,64))
        rect(pixels,x+1,93,7,24,(73,105,94))
        rect(pixels,x+1,93,2,22,(134,148,111))
        rect(pixels,x-1,116,12,2,(47,78,75))
    rect(pixels,179,91,26,5,(47,79,80))
    rect(pixels,179,91,26,1,(172,164,109))
    rect(pixels,188,87,8,6,(76,111,100))
    rect(pixels,190,86,4,5,(103,213,196))
    rect(pixels,191,87,2,2,(224,242,179))
    for _ in range(70):
        x, y = rng.randrange(115,240), rng.randrange(125,160)
        if pixels[y][x] in [(23,48,56),(62,97,81)]:
            rect(pixels,x,y,rng.choice([1,1,2,3]),1,rng.choice([(40,75,73),(74,114,85),(123,131,91)]))
    return pixels


output = Path(__file__).resolve().parents[1] / 'apps/web/public/art'
output.mkdir(parents=True, exist_ok=True)
png(output / 'foundation.png', landscape())
icon = image(16, 16, (20, 36, 56))
polygon(icon, [(8,1),(14,7),(8,14),(1,7)], (214,180,106))
polygon(icon, [(8,4),(11,7),(8,11),(4,7)], (55,107,88))
rect(icon,7,6,2,3,(103,213,196))
png(output / 'favicon.png', icon)
