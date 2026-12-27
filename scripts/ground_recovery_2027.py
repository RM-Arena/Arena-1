"""Public-observation rescue, guard searches and bounded navigation recovery.

Embedded at the end of a team policy. No hidden simulator state or extra commands.
"""
from sdk import _prepare_chapter4 as _recovery_graph, _route as _recovery_route

_recovery_parent_decide = decide
_recovery_parent_drive = drive
_RECOVERY_ROUTES = {}


def _recovery_blocked(a, b, blocks):
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = dx * dx + dy * dy
    for point in blocks:
        if math.dist(a, point) < .7 and (a[0]-point[0])*dx+(a[1]-point[1])*dy >= 0:
            continue
        u = max(0., min(1., ((point[0]-a[0])*dx+(point[1]-a[1])*dy) / max(length, 1e-9)))
        if math.hypot(a[0]+u*dx-point[0], a[1]+u*dy-point[1]) < .65:
            return True
    return False


def _recovery_route_graph(robot, obs, state):
    graph = _recovery_graph(obs['arena'], robot['team'], robot.get('transform_progress', 0) >= .99)
    blocks = tuple(tuple(b[:2]) for b in state.get('blocked', []) if b[2] > obs['time'])
    if not blocks:
        return graph
    key = (id(graph), blocks)
    if key not in _RECOVERY_ROUTES:
        nodes, edges, clear, inside = graph
        def clear_route(a, b, ignore=(), strict=True):
            return not _recovery_blocked(a, b, blocks) and clear(a, b, ignore, strict)
        edges = [[(j, length) for j, length in links if not _recovery_blocked(nodes[i], nodes[j], blocks)]
                 for i, links in enumerate(edges)]
        if len(_RECOVERY_ROUTES) >= 16:
            _RECOVERY_ROUTES.clear()
        _RECOVERY_ROUTES[key] = nodes, edges, clear_route, inside
    return _RECOVERY_ROUTES[key]


def _recovery_steer(robot, fields):
    move = fields.get('move', (0, 0))
    length = math.hypot(*move)
    if length > .02:
        course = math.atan2(move[1], move[0])
        heading = fields.get('heading', min((course, wrap(course + math.pi)), key=lambda h: abs(wrap(h - robot['heading']))))
        fields['heading'] = heading
        if robot.get('chassis_type') == 'wheel_legged':
            factor = max(.08, math.cos(min(abs(wrap(heading - robot['heading'])), math.pi / 2)) ** 2)
            fields['move'] = (move[0] * factor, move[1] * factor)
            fields['leg_height'] = .245
        if math.hypot(robot['vx'], robot['vy']) < .2:
            fields['power'] = 200
    return fields


def _recovery_path(robot, goal, obs, state, pace=1.):
    """Latch a reachable waypoint until passed, instead of choosing it again behind us."""
    start = (robot['x'], robot['y'])
    graph = _recovery_route_graph(robot, obs, state)
    nodes, _, clear, inside = graph
    target = tuple(goal)
    guarded, near_goal = inside(start, True), inside(target)
    ignore = {**guarded, **dict.fromkeys(near_goal)}
    waypoint = state.get('waypoint')
    if clear(start, target, ignore, True):
        waypoint = target
    elif waypoint is None or math.dist(start, waypoint) < .35 or not clear(start, waypoint, guarded, True):
        index = _recovery_route(graph, start, target, guarded, near_goal, True, .4)
        waypoint = nodes[index] if index is not None else None
    state['waypoint'] = waypoint
    if waypoint is None:
        return {'move': (0, 0), 'brake': True}
    # navigate preserves its own speed/brake and road-heading semantics on this leg.
    move = navigate(robot, waypoint, obs['arena'])
    result = {'move': move, 'brake': True}
    if getattr(move, 'heading', None) is not None:
        result['heading'] = move.heading
    length = math.hypot(*move)
    if length > pace:
        result['move'] = (move[0] / length * pace, move[1] / length * pace)
    return _recovery_steer(robot, result)


def drive(robot, goal, obs, memory, tolerance=.25, *args, **kwargs):
    fields = _recovery_parent_drive(robot, goal, obs, memory, tolerance, *args, **kwargs)
    if goal is None or not robot['alive'] or robot.get('tipped') or distance(robot, goal) <= tolerance:
        return fields
    state = memory.setdefault('bounded_navigation', {}).setdefault(str(robot['slot']), {})
    now = obs['time']
    # Changing roles or goals must clear the previous task's failure timer and waypoint.
    if math.dist(state.get('goal', goal), goal) > .7 or not state:
        state.clear()
        state.update(goal=tuple(goal), since=now, origin=(robot['x'], robot['y']), best=distance(robot, goal))
    if now < state.get('escape_until', -1):
        return _recovery_path(robot, state['escape'], obs, {}, .55)
    gap = distance(robot, goal)
    trail = state.setdefault('trail', [])
    trail.append((now, robot['x'], robot['y']))
    while trail and now - trail[0][0] > 8.:
        trail.pop(0)
    if gap < state['best'] - .4:
        state.update(best=gap, since=now)
    # A detour gets time to make progress. A repeated loop or a wedged drive is
    # abandoned after eight seconds, then follows the geometry route for 15 s.
    still = trail and now - trail[0][0] > 6. and math.dist((robot['x'], robot['y']), trail[0][1:]) < .3
    if (still or now - state['since'] > 8.) and now >= state.get('retry_at', -1):
        state.update(recover_until=now + 15., retry_at=now + 16., since=now, best=gap)
        state.pop('waypoint', None)
        if still:
            start = (robot['x'], robot['y'])
            graph = _recovery_graph(obs['arena'], robot['team'], robot.get('transform_progress', 0) >= .99)
            clear, guarded = graph[2], graph[3](start, True)
            move = fields.get('move', (0, 0))
            candidates = []
            for i in range(8):
                angle = robot['heading'] + math.tau * i / 8
                point = (start[0] + .95 * math.cos(angle), start[1] + .95 * math.sin(angle))
                if .4 < point[0] < 27.6 and .4 < point[1] < 14.6 and clear(start, point, guarded, True):
                    score = -math.cos(angle)*move[0]-math.sin(angle)*move[1] - .05*math.dist(point, goal)
                    candidates.append((score, point))
            if candidates:
                state.update(escape=max(candidates)[1], escape_until=now + 1.5)
                state['blocked'] = [b for b in state.get('blocked', []) if b[2] > now][-3:] + [[*start, now + 30.]]
                return _recovery_path(robot, state['escape'], obs, {}, .55)
        for key in ('nav_stall', 'max_routes'):
            memory.get(key, {}).pop(str(robot['slot']), None)
        if 'leg_memory' in globals():
            legs = leg_memory(robot, obs, memory)
            jump = legs.pop('nav_jump', None)
            if jump:
                memory.get('nav_locks', {}).pop(jump['lock'], None)
                legs.setdefault('banned_jumps', {})[jump['lock']] = now + 30.
    if now < state.get('recover_until', -1):
        return _recovery_path(robot, goal, obs, state, kwargs.get('pace', args[0] if args else 1.))
    return _recovery_steer(robot, fields) if robot['role'] == 'heavy' else fields


def _recovery_rescue(robot, ctx):
    if robot['role'] != 'heavy' or not robot['alive'] or robot.get('weak') or robot.get('tipped'):
        return None
    memory = ctx.state.setdefault('rescue_dispatch', {'tipped': {}, 'retry': {}})
    needs = [r for r in tipped_teammates(ctx.obs) if r['alive'] and r['id'] != robot['id'] and r['role'] != 'aerial']
    ids = {r['id'] for r in needs}
    for rid in list(memory['tipped']):
        if rid not in ids:
            memory['tipped'].pop(rid)
    for r in needs:
        memory['tipped'].setdefault(r['id'], ctx.time)
    task = memory.get('task')
    target = next((r for r in needs if task and r['id'] == task['target']), None)
    if task and (target is None or ctx.time - task['began'] > 35.):
        if target is not None:
            memory['retry'][target['id']] = ctx.time + 8.
        memory.pop('task', None)
        task = None
    if task is None:
        candidates = [r for r in needs if ctx.time - memory['tipped'][r['id']] >= 1.5
                      and ctx.time >= memory['retry'].get(r['id'], -1)]
        if not candidates:
            return None
        target = min(candidates, key=lambda r: distance(robot, (r['x'], r['y'])))
        angle = math.atan2(robot['y'] - target['y'], robot['x'] - target['x'])
        memory['task'] = task = {'target': target['id'], 'began': ctx.time, 'angle': angle, 'phase': 0}
    if robot.get('rescue_contact'):
        return {'move': (0, 0), 'brake': True, 'rescue': target['slot']}
    # Reposition a stalled grasp to another side, instead of repeating the same
    # unreachable arm pose for the rest of the match.
    gap = distance(robot, (target['x'], target['y']))
    if gap < 1.2:
        task.setdefault('contact_since', ctx.time)
    phase = min(3, int((ctx.time - task.get('contact_since', ctx.time)) // 9))
    angle = task['angle'] + phase * math.pi / 2
    goal = (target['x'] + .75 * math.cos(angle), target['y'] + .75 * math.sin(angle))
    fields = drive(robot, goal, ctx.obs, ctx.memory, .12) if gap > .90 or distance(robot, goal) > .18 else {'move': (0, 0), 'brake': True}
    if gap < 1.4:
        fields['heading'] = math.atan2(target['y'] - robot['y'], target['x'] - robot['x'])
    fields.update(rescue=target['slot'], fire=False)
    core = ctx.obs['assemblies'][ctx.team]
    if core['stage'] in ('moving', 'inserting'):
        fields['assembly_cancel'] = True
    return fields


def _recovery_guard(robot, ctx, fields):
    """Search with the camera; quiet, healthy guards also patrol inside their card."""
    if fields.get('aim') is None:
        fields['aim'] = wrap(ctx.time * 1.4 + robot['slot'] * 1.7)
    working = fields.get('fire') or any(fields.get(k) for k in
        ('rescue', 'pick_unit', 'install_launcher', 'assembly', 'assembly_insert', 'assembly_confirm', 'jump', 'arm', 'arm2'))
    state = ctx.state.setdefault('guard_search', {}).setdefault(str(robot['slot']), {})
    moving = math.hypot(*fields.get('move', (0, 0))) > .08
    if working or moving and 'target' not in state or robot.get('weak') or robot['hp'] < robot['max_hp'] * .5:
        state.clear()
        return fields
    state.setdefault('since', ctx.time)
    if ctx.time - state['since'] < 8.:
        return fields
    zones = [z for z in ctx.arena['zones'] if z['id'] in robot.get('last_raw_zones', [])
             and z['id'].endswith(('_base', '_central', '_outpost'))]
    if not zones:
        return fields
    graph = _recovery_graph(ctx.arena, ctx.team, robot.get('transform_progress', 0) >= .99)
    _, _, clear, inside = graph
    start = (robot['x'], robot['y'])
    guarded = inside(start, True)
    target = state.get('target')
    if target is None:
        candidates = []
        for radius in (.4, .65):
            for i in range(16):
                angle = math.tau * i / 16 + robot['slot']
                point = (start[0] + radius * math.cos(angle), start[1] + radius * math.sin(angle))
                if any(point_in_polygon(*point, z['polygon']) for z in zones) and clear(start, point, guarded, True):
                    candidates.append(point)
        if not candidates:
            state['since'] = ctx.time
            return fields
        state['target'] = target = candidates[int(ctx.time // 8) % len(candidates)]
    if math.dist(start, target) < .15 or ctx.time - state['since'] > 14.:
        state.clear()
        return fields
    fields.update(_recovery_path(robot, target, ctx.obs, state, .35))
    return fields


def decide(robot, ctx):
    if robot['role'] == 'aerial' or not robot['alive'] or robot.get('tipped'):
        return _recovery_parent_decide(robot, ctx)
    rescue = _recovery_rescue(robot, ctx)
    if rescue is not None:
        return rescue
    return _recovery_guard(robot, ctx, _recovery_parent_decide(robot, ctx))
