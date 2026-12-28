"""Figure 4-17. Loaded by season2027.py with the field mesh and material helpers."""


def s27_high_point(arena, block, root):
    """The two stair openings interrupt both the floor and the tapered octagonal wall."""
    team = block['id'].split('_')[0]
    sign = 1 if team == 'red' else -1
    cx, cy = block['x'] + block['w']/2, block['y'] + block['h']/2
    deck = block['elevation']
    ledge = next(t for t in arena['terrain'] if t['id'] == block['id']+'_ledge')
    base = ledge['elevation']

    def point(x, y):
        return cx + sign*x, cy + sign*y

    # The 1200 mm stairs cut 100 mm into the 2400 mm floor, leaving 97 mm
    # shoulders at both ends of each 1394 mm flat.
    floor = [point(x, y) for x, y in [
        (-.697,-1.2), (.697,-1.2), (1.2,-.697), (1.2,-.6), (1.1,-.6), (1.1,.6),
        (1.2,.6), (1.2,.697), (.697,1.2), (.6,1.2), (.6,1.1), (-.6,1.1),
        (-.6,1.2), (-.697,1.2), (-1.2,.697), (-1.2,-.697)]]
    s27_prism('HighPointDeck', floor, [deck]*len(floor), ROAD, root)
    c4_sides('HighPointRisers', floor, [floor_z(y)+deck for x,y in floor], base, SIDE, root)
    c4_sides('HighPointFoot', block['polygon'], [floor_z(y)+base for x,y in block['polygon']], 0, SIDE, root)

    # Plan sections from the east stairs to the far corner. Each row gives
    # the foot, the outer and inner edges of the coping, and its rise above
    # the deck. The two slopes at the stair ends share a single foot vertex.
    back = [
        ((1.4,-.6), (1.4,-.6), (1.2,-.6), .10),
        ((1.4,-1), (1.4,-.78), (1.2,-.697), .10),
        ((1.4,-1), (1.18,-.91), (1.04,-.857), .30),
        ((1,-1.4), (.755,-1.34), (.697,-1.2), .30),
        ((-1,-1.4), (-.755,-1.34), (-.697,-1.2), .30)]
    # The entire corner between the entrances stays at the low height.
    front = [
        ((1.4,.6), (1.4,.6), (1.2,.6), .10),
        ((1.4,1), (1.4,.78), (1.2,.697), .10)]
    for half in (back, front):
        # Reflect across x=y for the run to the south stairs. Skin each run
        # as one solid, following the tilted floor even on the diagonal faces.
        run = half + [(a[::-1], b[::-1], c[::-1], h) for a,b,c,h in reversed(half)]
        vertices, faces = {}, []
        def vertex(p, height):
            x, y = point(*p)
            return vertices.setdefault((x-14, 7.5-y, floor_z(y)+height), len(vertices))
        for i, (a, b, c, rise) in enumerate(run):
            ring = [vertex(a, base), vertex(b, deck+rise), vertex(c, deck+rise), vertex(c, base)]
            if not i:
                faces.append(ring)
            else:
                for j in range(4):
                    faces.append(tuple(dict.fromkeys((prev[j-1], prev[j], ring[j], ring[j-1]))))
            prev = ring
        faces.append(ring[::-1])
        c4_mesh('HighPointParapet', list(vertices), faces, SIDE, root)

    # Fan grilles on the two chamfered front corners of the lower landing.
    for a, b in zip(ledge['polygon'], ledge['polygon'][1:]):
        if min((a[1]-cy)*sign, (b[1]-cy)*sign) > 1.5 and a[0] != b[0] and a[1] != b[1]:
            centre = ((a[0]+b[0])/2, (a[1]+b[1])/2)
            yaw = math.atan2(a[0]-b[0], b[1]-a[1])
            s27_vent(root, centre, yaw, floor_z(centre[1])+base/2)
