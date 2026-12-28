import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  amtoolArgs,
  filler,
  groupData,
  longUrl,
  markupProblems,
  MAX_DESCRIPTION,
  messageProblems,
  SHAPES,
  shownDescription,
  sizeProblems,
  visibleText,
} from '../src/telegram-template.ts';

describe('visibleText', () => {
  it('drops the tags and decodes the entities Telegram decodes', () => {
    assert.equal(
      visibleText(
        '<b>A</b> &lt;b&gt; &amp; &quot;x&#34; &#39;y&#x27; &#43;1 <a href="u?a=1&amp;b">L</a>',
      ),
      `A <b> & "x" 'y' +1 L`,
    );
  });
});

describe('markupProblems', () => {
  it('accepts closed <b> and <a href> and escaped text', () => {
    assert.deepEqual(markupProblems('<b>x</b> <a href="https://x/?a=1&amp;b=2">R</a> &lt;'), []);
  });

  for (const [html, reason] of [
    ['<b>x', /<b> is never closed/],
    ['<b><a href="u">x</b></a>', /<\/b> closes <a>/],
    ['</a>', /closes nothing/],
    ['<a>x</a>', /has no href/],
    ['<i>x</i>', /not one the template uses/],
    ['1 < 2', /unescaped </],
    ['1 > 2', /unescaped >/],
    ['R&D', /unescaped &/],
  ] as const) {
    it(`reports ${html}`, () => assert.match(markupProblems(html).join('\n'), reason));
  }
});

describe('sizeProblems', () => {
  it('counts visible characters, not markup or link targets', () => {
    assert.deepEqual(sizeProblems('&amp;'.repeat(4096)), []);
    assert.match(sizeProblems('x'.repeat(4097)).join(), /4097 visible characters/);
    const link = `<a href="${longUrl(40_000, 'x')}">R</a>`;
    assert.match(sizeProblems(link).join(), /bytes, Telegram takes 32768/);
  });
});

describe('the data of the check', () => {
  it('builds the group of the brief: 30 alerts, 600 character descriptions, 150 character URLs', () => {
    const data = groupData(SHAPES[0] as never);
    assert.equal(data.alerts.length, 30);
    for (const alert of data.alerts) {
      assert.equal(alert.annotations['description']?.length, 600);
      assert.equal(alert.annotations['runbook_url']?.length, 150);
      assert.equal(alert.annotations['dashboard_url']?.length, 150);
    }
  });

  it('puts &<> right before the cut, so escaping before cutting would split an entity', () => {
    const text = filler(600, 's');
    assert.equal(text.slice(MAX_DESCRIPTION - 3, MAX_DESCRIPTION), '&<>');
    assert.equal(shownDescription(text), `${text.slice(0, MAX_DESCRIPTION)}\u2026`);
    assert.equal(shownDescription('short'), 'short');
  });

  it('renders with the html engine of Alertmanager (parse_mode HTML)', () => {
    assert.ok(amtoolArgs('t/*.tmpl', 'd.json').includes('--template.type=html'));
  });
});

describe('messageProblems', () => {
  const data = groupData({
    name: 't',
    firing: 1,
    resolved: 1,
    descriptionLength: 10,
    urlLength: 60,
  });
  const [resolved, firing] = data.alerts;
  const escape = (text = '') =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;');
  const block = (alert: typeof firing, bullet: string) =>
    `${bullet} ${escape(alert?.annotations['summary'])}\n` +
    `${escape(alert?.annotations['description'])}\n` +
    'since 2026-12-29 10:00 UTC\n<a href="u">Runbook</a>\n';
  const header = '\u{1F525} <b>FIRING</b> <b>ContainerRestarted</b>\nseverity <b>warning</b>\n';

  it('accepts firing before resolved, with the header first', () => {
    assert.deepEqual(
      messageProblems(data, `${header}\n${block(firing, '\u2022')}\n${block(resolved, '\u25e6')}`),
      [],
    );
  });

  it('reports resolved first, a missing header and a missing "more" line', () => {
    const problems = messageProblems(
      { ...data, alerts: [...data.alerts, ...data.alerts, ...data.alerts] },
      `x\n${block(resolved, '\u25e6')}`,
    ).join('\n');
    assert.match(problems, /first line is "x"/);
    assert.match(problems, /1 alert\(s\) shown, expected 5/);
    assert.match(problems, /alert 1 is "\u25e6 /);
    assert.match(problems, /last line is "Runbook"/);
  });
});
