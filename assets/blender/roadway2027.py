"""Paired highland crossings, manual figs. 4-27, 4-35 (B) and 4-38.

The two lanes run at different levels. The tall box girder over the lower
lane and the thin steel sheet over the road share one cheek. All details
are static and share the map's materials, so they batch into its meshes.
"""


def _tunnel_cheek(w, frame):
    """Cast cheek with an inset steel shoe, a bevel and a sloping end cap."""
    half, edge, top = w['w']/2, w['h']/2, w['height']
    chamfer = w['chamfer_m']
    outer = 1 if -1 in w['chamfer'] else -1
    # The 2.9 m outer guides have a run-out at each end. Use matching
    # cross-sections so the bevel and its trim never pinch to a zero-area tip.
    run = .165 if 'ends' in w['chamfer'] else 0
    sections = [(-half, 0), (half, 0)]
    if run:
        sections = [(-half, chamfer), (-half+run, 0), (half-run, 0), (half, chamfer)]
    profile = [(-edge, .036), (edge, .036), (edge, top-chamfer),
               (edge-chamfer, top), (-edge+.006, top), (-edge, top-.006)]
    verts = [(x, outer*y, z-drop if i >= 2 else z)
             for x, drop in sections for i, (y, z) in enumerate(profile)]
    n = len(profile)
    faces = [tuple(range(n)), tuple(range(len(verts)-n, len(verts)))]
    for j in range(len(sections)-1):
        for i in range(n):
            a, b = j*n+i, j*n+(i+1)%n
            faces.append((a, b, b+n, a+n))
    # Project the kerb texture onto the vertical faces as well as the top.
    # Keep the sides flush: even a raised panel seam narrows the passage.
    cheek = c4_mesh('CastCheek', verts, faces, KERB, frame).data
    uv = cheek.uv_layers.active.data
    for face in cheek.polygons:
        if abs(face.normal.z) < .5:
            for index in face.loop_indices:
                v = cheek.vertices[cheek.loops[index].vertex_index].co
                uv[index].uv = ((v.x if abs(face.normal.y) > .5 else v.y)*.4, v.z*.4)

    # Embed the foot a few mm into the tilted slab. All side fittings lie
    # inside the specified 155 mm section, leaving both passages 800 mm wide.
    box('FootLiner', (w['w']-.002, w['h']-.009, .044), (0, 0, .014), DARK, frame, 0)
    box('ToeGuard', (w['w']-.006, w['h'], .022), (0, 0, .014), STEEL, frame, .002)
    usable = half-run
    y = -.5*outer*(chamfer-.006)
    width = w['h']-chamfer-.015
    # Separate wear strips with narrow expansion joints. Their paired
    # fasteners are recessed into the strip, below its outside plane.
    bolts = []
    for i in range(4):
        x = usable*((i+.5)*.5-1)
        box('WearStrip', (usable/2-.008, width, .004), (x, y, top+.001), SIDE, frame, .0015)
        for sign in (-1, 1):
            bolts.append((x+sign*(usable/4-.030), y, top+.0006))
    s27_bolts(frame, bolts, .008, DARK)
    # Both end faces remain visible to a low pilot camera. The dark return
    # and the shallow centre panel are aligned below the sloping lead-in.
    h = top-chamfer-(chamfer if run else 0)-.066
    for sign in (-1, 1):
        end = sign*half
        box('ToeRebate', (.003, w['h']-.023, h), (end, 0, .050+h/2), DARK, frame, .001)
        box('EndShield', (.003, w['h']-.037, h-.016),
            (end+sign*.002, 0, .050+h/2), STEEL, frame, .001)
        if run:
            steel = [(.0, top-chamfer), (run, top), (run, top+.003), (.0, top-chamfer+.003)]
            c4_local_prism('RampNose', [(end-sign*x, z) for x, z in steel],
                           width, STEEL, frame, 'y', y-width/2)


def _tunnel_span(w, frame):
    """Fig. 4-35 B: 167 mm box girder. Fig. 4-38: 20 mm removable metal plate."""
    half, top = w['h']/2, w['height']
    bevel = w.get('chamfer_m', .004)
    # Roof-local +X runs across the road from the highland to the fence.
    # The near obstacle also spans the inner 155 mm rail. Seat both spans
    # just inside the cheeks instead of laying a box across their caps.
    near = w['id'].endswith('_near_tunnel_roof')
    right = w['w']/2 if near else .4
    left = right-.8
    centre = (right+left)/2
    # The near girder reaches into the sloped shoulder on the shared cheek.
    start, stop = left-.007, right+(.018 if near else .007)
    profile = [(-half+.003, 0), (half-.003, 0), (half, .003),
               (half, top-bevel), (half-bevel, top), (-half+bevel, top),
               (-half, top-bevel), (-half, .003)]
    c4_local_prism('PortalGirder', profile, stop-start, KERB if near else STEEL, frame, 'x', start)
    if near:
        # A recessed web with folded edge returns on both exposed faces.
        for sign in (-1, 1):
            box('GirderWeb', (.787, .003, .094), (centre, sign*half, .068), DARK, frame, .001)
            for dx in (-.193, .193):
                box('GirderPanel', (.374, .004, .077),
                    (centre+dx, sign*(half+.0015), .068), STEEL, frame, .0015)
    # Slightly inset edges leave the underpass clear at the Z from the
    # collision model. Low grip grooves break up the glare on the steel.
    cover_width = w['h']-2*bevel-.008
    box('SpanPlate', (.799, cover_width, .003),
        (centre, 0, top+.001), STEEL if near else ALLOY, frame, .001)
    half_track = cover_width/2-.022
    for sign in (-1, 1):
        box('SpanEdge', (.80, .010, .001),
            (centre, sign*half_track, top+.0028), DARK, frame, 0)
    for j in range(-3, 4):
        box('GripGroove', (.653, .004, .001),
            (centre, j*(half_track-.019)/3, top+.0027), DARK, frame, 0)
    s27_bolts(frame, [(x, y, top+.0005) for x in (left+.035, right-.035)
                      for y in (-half_track+.027, 0, half_track-.027)], .007, DARK)


def s27_tunnel_wall(w, root):
    if w['id'].endswith(('_road_tunnel_post', '_road_tunnel_roof')):
        return True  # The portal is part of s27_highland_rim.
    if not w['id'].endswith(('_near_tunnel_side', '_far_tunnel_side',
                            '_near_tunnel_roof', '_far_tunnel_roof')):
        return False
    point = (w['x']+w['w']/2, w['y']+w['h']/2)
    frame = s27_local(root, w['id'], point, w['rotation'], w['bottom'])
    (_tunnel_span if w['id'].endswith('_roof') else _tunnel_cheek)(w, frame)
    return True


def s27_tunnel_finish(arena, root):
    """Seat the road sheets against the approach and cover millimetre-wide
    drafting breaks. The arrows, outside lines and white stop bars are still
    drawn by s27_field_paint at the original coordinates.
    """
    pieces = {t['id']: t for t in arena['terrain']}
    ramp = pieces['red_near_tunnel_access']
    far = pieces['red_far_tunnel_floor']
    deck = pieces['central_red_end_slope']
    low, high = ramp['ramp_start'][0], ramp['ramp_end'][0]
    road = ramp['elevation']
    left = far['x']
    right = left+far['w']
    near0, near1 = far['y']-.8, far['y']
    far0, far1 = far['y']+.155, far['y']+far['h']-.155

    for mirror in (False, True):
        def strip(name, x0, x1, y0, y1, z0, z1, material):
            pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
            if mirror:
                pts = [(28-x, 15-y) for x, y in pts]
            s27_prism(name, pts, [z0, z1, z1, z0], material, root)

        # Folded metal return on the highland end slope. A 4 mm plan gap
        # borders the road and increases to 14 mm along the upper tunnel rail.
        boundary = deck['y']+deck['h']
        strip('DeckSill', deck['x']+.185, right, boundary-.010, ramp['y']+.001,
              road+.002, road+.002, STEEL)
        # At the outer passage the opposite highland starts 1 mm beyond
        # the road. Cap the transverse seams, leaving the printed bars clear.
        for x in (left, right):
            strip('RoadThreshold', x-.014, x+.014, far0, far1,
                  road+.0009, road+.0009, STEEL)
        # Straight anti-slip strips along each side of the eleven-degree
        # approach. Split the strips at both changes of slope.
        lap = .013
        rise = lap*road/(low-high)
        for y0, y1 in [(near0+.008, near0+.034), (near1-.034, near1-.008)]:
            strip('RampGrip', high+lap, low-lap, y0, y1, road-rise+.001, rise+.001, DARK)
        for x in (high, low):
            for x0, x1 in ((x-lap, x), (x, x+lap)):
                z0 = c4_height(ramp, x0, near0)
                z1 = c4_height(ramp, x1, near0)
                strip('RampSill', x0, x1, near0, near1, z0+.001, z1+.001, STEEL)


def s27_highland_rim(arena, rim, root):
    """One closed shell from the near tunnel to the road portal (figs. 4-27, 34, 35).

    The plinth replaces the common edge on the inside of the kerb. The arch
    replaces the common face on the outside. Neither joint has end caps.
    """
    team = rim['id'].split('_')[1]
    sign = 1 if team == 'red' else -1
    pad = next(t for t in arena['terrain'] if t['id'] == team+'_outpost_pedestal')
    roof = next(w for w in arena['obstacles'] if w['id'] == team+'_road_tunnel_roof')
    post = next(w for w in arena['obstacles'] if w['id'] == team+'_road_tunnel_post')
    pts = rim['polygon'].copy()
    nose = pad['polygon']
    k = pts.index(nose[-1])
    assert pts[k+1] == nose[0] and rim['elevation'] == pad['elevation']
    pts[k:k+2] = nose[::-1]
    height = rim['elevation']
    # Local U runs from the centre of the opening towards the highland.
    cx, cy = roof['x']+roof['w']/2, roof['y']+roof['h']/2
    half = roof['h']/2
    clear = half-post['h']
    bottom, top = roof['bottom'], roof['bottom']+roof['height']
    bevel = roof['chamfer_m']
    ends = [[round(cx+sign*half, 6), round(cy+sign*v, 6)] for v in (-roof['w']/2, roof['w']/2)]
    idx = pts.index(ends[0])
    assert pts[idx+1] == ends[1]

    # The fan sits normal to the exposed diagonal between portal and plinth.
    a, b = pts[idx-2:idx]
    point = tuple(a[j]+(b[j]-a[j])*.43 for j in (0, 1))
    s27_vent(root, point, math.atan2(b[0]-a[0], a[1]-b[1]), floor_z(point[1])+.19)

    # Fig. 4-35: continue the diagonal across the haunch. The extra triangle
    # beside the post belongs to the arch, not a square step at its foot.
    ends[0] = b
    del pts[idx]
    vertices, faces = {}, []

    def vertex(x, y, z):
        return vertices.setdefault((x-14, 7.5-y, z), len(vertices))

    # Split only at the floor ridge. Both halves share the two ridge vertices,
    # so neither the cap nor the vertical skin has a joint along the crossing.
    outline, _ = s27_ridge(pts, [height]*len(pts))
    base = [vertex(x, y, floor_z(y)) for x, y in outline]
    cap = [vertex(x, y, floor_z(y)+height) for x, y in outline]
    for low in (True, False):
        ids = [i for i, (_, y) in enumerate(outline) if (y <= 7.5 if low else y >= 7.5)]
        faces.extend(([cap[i] for i in ids], [base[i] for i in reversed(ids)]))
    for i, p in enumerate(outline):
        if p != ends[1]:
            faces.append((base[i-1], base[i], cap[i], cap[i-1]))

    # Sweep a U section, including the posts, directly off the open rim face.
    # The two bottom corners and two shoulders use the rim's own vertices.
    sections = []
    for x, y in ends:
        ground = floor_z(y)
        outer = (x-cx)*sign
        section = [(outer, ground), (clear, ground), (clear, bottom), (-clear, bottom),
                   (-clear, ground), (-half, ground), (-half, top-bevel),
                   (-half+bevel, top), (half-bevel, top), (outer, ground+height)]
        ids = [vertex(round(cx+sign*u, 6), y, z) for u, z in section]
        sections.append(ids)
        faces.append(ids)
    start, stop = sections
    for i in range(1, len(start)):
        faces.append((start[i-1], start[i], stop[i], stop[i-1]))
    shell = c4_mesh('HighlandRim', list(vertices), faces, KERB, root)
    # Round exposed edges as a unit. Individual bevels on straight runs leave
    # V-shaped openings at every change of direction.
    bevel_mod = shell.modifiers.new('FoldedEdges', 'BEVEL')
    bevel_mod.width = .003
    bevel_mod.segments = 2
    bpy.context.view_layer.objects.active = shell
    bpy.ops.object.modifier_apply(modifier=bevel_mod.name)

    frame = s27_local(root, 'RoadPortal', (cx, cy), roof['rotation'], top)
    flat = roof['h']-2*bevel
    box('BridgeCover', (roof['w']-.015, flat-.012, .003), (0, 0, .0015), STEEL, frame, 0)
    s27_bolts(frame, [(x, y, .003) for x in (-roof['w']/2+.04, roof['w']/2-.04)
                      for y in (-flat/2+.05, 0, flat/2-.05)])
