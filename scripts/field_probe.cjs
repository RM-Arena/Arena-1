// Probe exported field geometry with the same terrain and paint fit as ArenaScene.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript');
const T = require(path.join(path.dirname(require.resolve('three')), 'three.module.js'));
const {GLTFLoader} = require('three/examples/jsm/loaders/GLTFLoader.js');
const arena = require('../config/rules.json').maps.rmuc2027;

function frontend(name, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/src', name + '.ts'), 'utf8');
  const scope = {exports: {}, require: n => imports[n] ?? require(n)};
  const compilerOptions = {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022};
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions}).outputText, scope);
  return scope.exports;
}

const terrain = frontend('terrain');
const {fitFieldPaint} = frontend('fieldPaint', {three: T, './terrain': terrain});
const asset = path.join(__dirname, '../frontend/public', arena.asset);

async function loadField(file = process.env.RMUC_TEST_MAP || asset, {fit = true} = {}) {
  const data = fs.readFileSync(file);
  // Omit texture decoding in Node. Preserve all offsets into the binary chunk.
  const end = 20 + data.readUInt32LE(12), model = JSON.parse(data.subarray(20, end));
  model.materials = model.materials.map(({name, doubleSided}) => ({name, doubleSided}));
  model.images = [];
  model.textures = [];
  const json = Buffer.from(JSON.stringify(model));
  if (json.length > end - 20) throw Error('GLB JSON exceeds the original chunk');
  data.fill(32, 20, end);
  json.copy(data, 20);
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const {scene} = await new GLTFLoader().parseAsync(bytes, '');
  if (fit) fitFieldPaint(scene, arena);
  scene.updateMatrixWorld(true);
  return scene;
}

module.exports = {loadField, arena, terrain, T, fitFieldPaint};
