"""Build the documentation's SVG diagrams (standard library only).

Run after changing the diagrams or the 2027 layout; --check detects stale SVG files.
These are learning aids, not screenshots, performance measurements or path plans.
"""
import argparse
from html import escape
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / 'docs/media'
RULES = json.loads((ROOT / 'config/rules.json').read_text(encoding='utf-8'))
# The app's palette: graphite and bone, red and blue only for the two sides.
PAPER, PANEL, RAISED, RULE = '#0f1013', '#1a1c21', '#25282e', '#3a3e46'
RED, BLUE, INK, MUTED = '#ff4d40', '#3b93ff', '#f4f2ed', '#a9abb1'
TINT = {'red': '#ff8a7e', 'blue': '#8cc0ff'}


def text(x, y, value, size=22, color=INK, anchor='start', weight=400, halo=False):
    outline = f' stroke="{PAPER}" stroke-width="6" stroke-linejoin="round" paint-order="stroke"' if halo else ''
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" text-anchor="{anchor}" font-weight="{weight}"{outline}>{escape(str(value))}</text>'


def rect(x, y, width, height, fill=PANEL):
    return f'<rect x="{x}" y="{y}" width="{width}" height="{height}" fill="{fill}"/>'


def svg(title, description, width, height, elements):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="title desc">
<title id="title">{escape(title)}</title><desc id="desc">{escape(description)}</desc>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10z" fill="{MUTED}"/></marker>
<pattern id="bumps" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M3 0V10" stroke="{PAPER}" stroke-width="3" opacity=".55"/></pattern></defs>
<rect width="{width}" height="{height}" fill="{PAPER}"/>
<g font-family="-apple-system,'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif">{''.join(elements)}</g></svg>
'''


def arrow(path):
    return f'<path d="{path}" fill="none" stroke="{MUTED}" stroke-width="2.5" marker-end="url(#arrow)"/>'


def workflow():
    """Two clocks: a development window that ends in a submission, then matches that feed the next one."""
    def step(x, y, number, title, *lines):
        # The number sits between two light bars, like a robot's armour plate.
        return [rect(x, y, 340, 178), rect(x+24, y+24, 5, 36, RED), rect(x+73, y+24, 5, 36, BLUE),
                text(x+51, y+52, number, 30, INK, 'middle', 700), text(x+98, y+52, title, 27, INK, weight=600),
                *(text(x+24, y+104+i*36, line, 21, MUTED) for i, line in enumerate(lines))]
    parts = [text(40, 58, '开发窗口', 24, INK, weight=600), text(152, 58, '读规则、写代码、练习，全在同一段计时里', 21, MUTED),
             *step(40, 84, 1, '创建任务', '选赛季、方式和阵容', '拿到规则与任务目录'),
             *step(430, 84, 2, '开发与练习', '改策略和战术卡', '看错误、结果和回放'),
             *step(820, 84, 3, '提交', '截止前最后一版参赛', '只保存文件不算提交'),
             arrow('M386 173 H424'), arrow('M776 173 H814'),
             text(40, 350, '比赛', 24, INK, weight=600), text(104, 350, '运行提交的程序，不调用语言模型', 21, MUTED),
             *step(820, 376, 4, '对战', '每 0.1 秒决策一次', '引擎执行动作和规则'),
             *step(430, 376, 5, '复盘', '找出丢点、缺弹的原因', '只挑一个问题来改'),
             arrow('M990 268 V370'), arrow('M814 465 H776'), arrow('M600 370 V268'),
             text(620, 328, '改完再练习、再提交', 21, MUTED)]
    return svg('策略从开发到比赛的流程', '在开发窗口内创建任务、开发练习、提交。提交的版本参加对战，复盘后回到练习，继续改进。', 1200, 590, parts)


def field():
    """The real 2027 layout from above: raised ground, walls and buff cards, with the places a newcomer needs."""
    arena, scale, left, top = RULES['maps']['rmuc2027'], 41, 26, 26
    width, height = arena['width']*scale+2*left, arena['height']*scale+2*top+44
    px, py = lambda x: round(left+x*scale, 1), lambda y: round(top+y*scale, 1)
    points = lambda polygon: ' '.join(f'{px(x)},{py(y)}' for x, y in polygon)
    shade = lambda z: '#22252b' if z < .15 else '#2b2f36' if z < .25 else '#343841' if z < .5 else '#414650'
    parts = [rect(left, top, arena['width']*scale, arena['height']*scale, '#16181c')]
    for t in sorted(arena['terrain'], key=lambda t: t['elevation']):
        fill = '#262a30' if t['kind'] == 'ramp' else shade(t['elevation'])
        parts.append(f'<polygon points="{points(t["polygon"])}" fill="{fill}" stroke="{RULE}" stroke-width="1"/>')
        if t['kind'] == 'bumps':
            parts.append(f'<polygon points="{points(t["polygon"])}" fill="url(#bumps)"/>')
    for o in arena['obstacles']:
        cx, cy, w, h = px(o['x']+o['w']/2), py(o['y']+o['h']/2), o['w']*scale, o['h']*scale
        turn = o.get('rotation', 0)*180/3.141592653589793
        parts.append(f'<rect x="{cx-w/2:.1f}" y="{cy-h/2:.1f}" width="{w:.1f}" height="{h:.1f}" transform="rotate({turn:.1f} {cx} {cy})" fill="#565b66"/>')
    zones = {z['id']: z for z in arena['zones']}
    for team, color in (('red', RED), ('blue', BLUE)):
        for kind in ('base', 'fortress', 'outpost', 'central', 'supply', 'high_point'):
            parts.append(f'<polygon points="{points(zones[f"{team}_{kind}"]["polygon"])}" fill="{color}" fill-opacity=".2" stroke="{color}" stroke-width="2"/>')
        for kind in ('resource', 'workbench', 'assembly'):
            z = zones[f'{team}_{kind}']
            parts.append(f'<circle cx="{px(z["x"])}" cy="{py(z["y"])}" r="{z["radius"]*scale*.8:.1f}" fill="none" stroke="{color}" stroke-width="2" stroke-dasharray="5 4"/>')
        for (x, y), r in ((arena['bases'][team], 17), (arena['outposts'][team], 11)):
            parts.append(f'<circle cx="{px(x)}" cy="{py(y)}" r="{r}" fill="{color}"/>')
    parts.append(f'<path d="M{px(13.2)} {py(8.3)} L{px(14.8)} {py(6.7)}" stroke="{INK}" stroke-width="7"/>')
    label = lambda x, y, value, color=INK, size=22: text(px(x), py(y), value, size, color, 'middle', 600, True)
    parts += [label(2.4, 9.0, '红方基地', TINT['red']), label(6.57, 9.1, '堡垒', TINT['red']), label(1.75, 11.35, '补给区', TINT['red']),
              label(2.35, 14.45, '资源岛', INK, 18), label(2.2, 12.6, '工作台', INK, 18), label(1.6, 2.95, '制高点', TINT['red']),
              label(9.75, 10.95, '红方前哨', TINT['red']), label(10.15, 7.0, '高地卡', TINT['red']),
              label(6.4, 14.1, '起伏路', INK, 20), label(14.05, 14.6, '隧道', INK, 20), label(14.05, 9.75, '装配区', INK, 22), label(14.05, 5.75, '能量机关', INK, 22),
              label(25.6, 9.0, '蓝方基地', TINT['blue']), label(21.43, 9.1, '堡垒', TINT['blue']), label(26.25, 3.95, '补给区', TINT['blue']),
              label(25.65, .85, '资源岛', INK, 18), label(25.8, 2.7, '工作台', INK, 18), label(26.4, 12.35, '制高点', TINT['blue']),
              label(18.25, 4.35, '蓝方前哨', TINT['blue']), label(17.85, 8.25, '高地卡', TINT['blue']),
              label(21.6, 1.2, '起伏路', INK, 20), label(13.95, .8, '隧道', INK, 20),
              text(left, height-20, '颜色越亮，地面越高。彩色区域是增益卡，虚线圈是取件、装炮和装配的位置。', 20, MUTED),
              text(width-left, height-20, '28 × 15 米', 20, MUTED, 'end')]
    return svg('2027 场地俯视图', '红方在左，蓝方在右，场地中心对称。标出双方基地、堡垒、前哨、高地卡、补给区、制高点，以及中央的装配区和能量机关。轮廓取自场地配置。', width, height, parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    diagrams = {'strategy-workflow.svg': workflow(), 'field-2027-guide.svg': field()}
    stale = []
    for name, content in diagrams.items():
        target = MEDIA / name
        if not target.exists() or target.read_text(encoding='utf-8') != content:
            stale.append(name)
            if not args.check:
                target.write_text(content, encoding='utf-8')
    if args.check and stale:
        raise SystemExit('Stale documentation diagrams: '+', '.join(stale))
    print(('Updated: '+', '.join(stale)) if stale else 'Documentation diagrams are current')


if __name__ == '__main__':
    main()
