"""Audit the built-in model sources independently of the lowering compiler."""
import json
import math
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / 'models/robots'
CATALOG = json.loads((ROOT / 'config/rules.json').read_text(encoding='utf-8'))['robot_designs']


def xyz(element, field='pos'):
    return tuple(map(float, element.get(field, '0 0 0').split()))


def carriers(node, parent=(0., 0., 0.)):
    # All built-in joint frames are axis aligned at q=0. The locked inertia
    # includes the stowed arms, while each drone is weighed independently.
    if node.get('childclass') == 'drone':
        return
    pos = tuple(a+b for a, b in zip(parent, xyz(node)))
    props = node.find('inertial')
    if props is not None:
        center = tuple(a+b for a, b in zip(pos, xyz(props)))
        yield float(props.get('mass')), center, xyz(props, 'diaginertia')
    for child in node.findall('body'):
        yield from carriers(child, pos)


class RobotSources(unittest.TestCase):
    def test_source_catalog_and_locked_inertias(self):
        folders = {p.name for p in MODELS.iterdir() if p.is_dir() and p.name.isdecimal()}
        self.assertEqual(folders, CATALOG.keys())
        for key, design in CATALOG.items():
            with self.subTest(key=key):
                folder = MODELS/key
                self.assertTrue((folder/'rmuc.toml').is_file())
                root = ET.parse(folder/'robot.xml').find('worldbody/body')
                self.assertEqual(root.get('name'), 'chassis')
                parts = list(carriers(root))
                total = math.fsum(m for m, _, _ in parts)
                self.assertAlmostEqual(total, design['mass_kg'], places=11)
                for i in range(3):
                    com = math.fsum(m*p[i] for m, p, _ in parts) / total
                    self.assertAlmostEqual(com, design['com_m'][i], places=11)
                    inertia = math.fsum(
                        diag[i] + m*sum((p[j]-design['com_m'][j])**2 for j in range(3) if j != i)
                        for m, p, diag in parts
                    )
                    self.assertAlmostEqual(inertia, design['inertia_kgm2'][i], places=11)
                for props in root.iter('inertial'):
                    diag = xyz(props, 'diaginertia')
                    self.assertGreater(min(diag), 0)
                    self.assertLessEqual(2*max(diag), sum(diag))
                for geom in root.iter('geom'):
                    if geom.get('class') == 'collision':
                        self.assertIn(geom.get('type'), ('box', 'sphere', 'cylinder', 'capsule'))

    def test_stowed_leg_branches_meet_on_the_hub(self):
        for key, design in CATALOG.items():
            if design['chassis_type'] != 'wheel_legged':
                continue
            model = ET.parse(MODELS/key/'robot.xml')
            angles = {m.get('joint'): float(m.get('user').split()[1])
                      for m in model.findall('actuator/motor')}
            for hip in model.iter('body'):
                if not hip.get('name').startswith('hip_'):
                    continue
                with self.subTest(key=key, hip=hip.get('name')):
                    x, y, z = xyz(hip)
                    knee = hip.find('body')
                    upper = angles[hip.get('name')]
                    lower = upper + angles[knee.get('name')]
                    a, b = -xyz(knee)[2], -xyz(knee.find('body'))[2]
                    self.assertAlmostEqual(x-a*math.sin(upper)-b*math.sin(lower), 0.)
                    self.assertAlmostEqual(abs(y)*2, design['track_m'])
                    self.assertAlmostEqual(z-a*math.cos(upper)-b*math.cos(lower),
                                           design['hip_height_m']-design['leg_nominal_m'])

    def test_arm_links_and_jaw_couplings(self):
        for key, design in CATALOG.items():
            model = ET.parse(MODELS/key/'robot.xml')
            links = [b for b in model.iter('body') if b.get('childclass') == 'arm']
            with self.subTest(key=key):
                self.assertEqual(len(links), design['arm_count']*8)
                couplings = model.findall('equality/joint')
                self.assertEqual(len(couplings), design['arm_count'])
                for c in couplings:
                    prefix, suffix = c.get('joint1').split('_', 1)
                    self.assertEqual((suffix, c.get('joint2')), ('jaw_1', prefix+'_jaw_0'))
                    self.assertEqual(xyz(c, 'polycoef'), (0., -1., 0., 0., 0.))
                    parts = [b.find('inertial') for b in links if b.get('name').startswith(prefix+'_')]
                    self.assertEqual(len(parts), 8)
                    self.assertAlmostEqual(sum(float(p.get('mass')) for p in parts),
                                           design[prefix]['moving_mass_kg'])


if __name__ == '__main__':
    unittest.main()
