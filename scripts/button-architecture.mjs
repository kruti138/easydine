import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'rolldown/parseAst';

const migrate = process.argv.includes('--migrate');
const wrapForms = process.argv.includes('--wrap-forms');
const inventory = process.argv.includes('--inventory');
const rows = [];
let violations = 0;
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : /\.[jt]sx$/.test(file) ? [file] : [];
  });
}
for (const file of walk('src')) {
  let source = fs.readFileSync(file, 'utf8');
  const tree = parseAst(source, { lang: 'tsx' }, file);
  const edits = [];
  const counts = { native: 0, shared: 0, forms: 0, clicks: 0, submits: 0, asyncCandidates: 0, links: 0, changes: 0, keyboard: 0 };
  const actions = [];
  const line = pos => source.slice(0, pos).split('\n').length;
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'JSXElement') {
      const opening = node.openingElement;
      const tag = opening.name.name;
      if (tag === 'button') {
        counts.native++;
        if (!file.endsWith(path.join('ui', 'Primitives.tsx'))) {
          violations++;
          edits.push([opening.name.start, opening.name.end, 'GlobalButton unstyled']);
          if (node.closingElement) edits.push([node.closingElement.name.start, node.closingElement.name.end, 'GlobalButton']);
        }
      }
      if (['EdButton', 'GlobalButton', 'AsyncButton'].includes(tag)) counts.shared++;
      if (tag === 'form') counts.forms++;
      if (tag === 'a') counts.links++;
      for (const attr of opening.attributes) {
        const name = attr.name?.name;
        if (name === 'onChange') { counts.changes++; actions.push(line(attr.start) + ':onChange'); }
        if (name === 'onKeyDown' || name === 'onKeyUp') { counts.keyboard++; actions.push(line(attr.start) + ':' + name); }
        if (name === 'onClick' || name === 'onSubmit') {
          counts[name === 'onClick' ? 'clicks' : 'submits']++;
          actions.push(line(attr.start) + ':' + name);
          if (name === 'onSubmit' || /\basync\b|\bguard\(/.test(source.slice(attr.start, attr.end))) counts.asyncCandidates++;
        }
        if (name === 'onSubmit' && attr.value?.expression?.callee?.name !== 'globalFormAction') {
          violations++;
          if (!migrate && !wrapForms && !inventory) console.error(file + ':' + line(attr.start) + ' wrap onSubmit with formAction');
        }
        if (wrapForms && name === 'onSubmit' && attr.value?.expression &&
            !(attr.value.expression.type === 'CallExpression' && attr.value.expression.callee.name === 'globalFormAction')) {
          const expression = attr.value.expression;
          edits.push([expression.start, expression.end, 'globalFormAction(' + source.slice(expression.start, expression.end) + ')']);
        }
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(tree);
  if (Object.values(counts).some(Boolean)) rows.push({ file: file.replaceAll('\\', '/'), ...counts, actions });
  if ((migrate || wrapForms) && edits.length) {
    for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
    let target = path.relative(path.dirname(file), wrapForms ? 'src/lib/async-action' : 'src/components/ui/Primitives').replaceAll('\\', '/');
    if (!target.startsWith('.')) target = './' + target;
    source = (wrapForms ? "import { formAction as globalFormAction } from '" : "import { EdButton as GlobalButton } from '") + target + "';\n" + source;
    fs.writeFileSync(file, source);
  }
}
if (inventory) {
  const totals = rows.reduce((a, r) => {
    for (const key of Object.keys(a)) a[key] += r[key];
    return a;
  }, { native: 0, shared: 0, forms: 0, clicks: 0, submits: 0, asyncCandidates: 0, links: 0, changes: 0, keyboard: 0 });
  fs.writeFileSync('BUTTON_INVENTORY.md', '# Button and action inventory\n\nStatic TSX sites, including forms and click handlers. Dynamic instances and callbacks require manual verification. Async candidates are inferred from submit, async and guard syntax.\n\nTotals: ' + JSON.stringify(totals) + '\n\n| File | Native | Shared | Forms | Clicks | Submits | Links | Changes | Keyboard | Async candidates | Action locations |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |\n' +
    rows.map(r => '| ' + [r.file, r.native, r.shared, r.forms, r.clicks, r.submits, r.links, r.changes, r.keyboard, r.asyncCandidates, r.actions.join(', ')].join(' | ') + ' |').join('\n') + '\n');
}
if (!migrate && !wrapForms && !inventory && violations) {
  console.error(violations + ' raw button implementations outside the shared primitive.');
  process.exitCode = 1;
}
