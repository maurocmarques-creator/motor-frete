// reajuste.js — aba "Reajuste" da Análise de custo.
//
// Importa a tabela de venda do cliente (Excel do Brudam: uma aba com as zonas/trechos e outra "Por Cidade" com cidade -> zona),
// guarda no banco (Supabase, chave `<projeto>_reajustes`) e recalcula o histórico (tela 147) com o reajuste informado,
// mostrando resultado atual x novo, ganho e margem contra a meta de cada serviço.
//
// Modelo da tabela (mesmo das tabelas por trecho do Brudam):
//   frete (sem ICMS) = mínimo (até a franquia, 50 kg) + excedente (peso - franquia) x R$/kg + advalorem (% da NF)
//                      + pedágio (arredonda p/ cima peso/100 x valor) + TDE (quando a zona tem TDE e o CT-e a cobrou)
//   frete = subtotal ÷ (1 - alíquota)   (ICMS "por dentro"; a alíquota de cada CT-e = ICMS ÷ frete da própria tela 147)
// Conciliação: antes de reajustar, a tabela é aplicada ao histórico sem reajuste e comparada com o frete real de cada CT-e.
//   Confere (dentro da tolerância) -> o reajuste usa a tabela; Divergente -> fica fora do reajuste (ou usa a mesma variação %,
//   à escolha); cidade fora da tabela -> fica fora. Assim o impacto só mostra o que a tabela explica de fato.
// Resultado novo: frete novo - custos (que não mudam) - ICMS, impostos e comissão (que acompanham o frete).

let _rjTabelas = [];          // tabelas guardadas (e a recém importada, ainda não salva)
let _rjSelId = '';
let _rjCarregou = false;
let _rjLocal = false;         // true = sem permissão/banco: tabelas só neste navegador
const _rjAj = { min: 0, exc: 0, adv: 0, ped: 0, tde: 0 };   // reajuste (%) por item da tabela
let _rjAjZona = {};           // reajuste extra (%) por zona
let _rjDiv = 'manter';        // CT-e que não conferem: 'manter' (fora do reajuste) | 'prop' (mesma variação %)
const _rjMeta = { eco: [10, 15], exp: [15, 20] };            // margem alvo (%) por serviço: mínimo e máximo
let _rjPrepKey = '';
const RJ_GRUPOS = { eco: 'Econômico', exp: 'Expresso', out: 'Outros serviços' };
const RJ_ITENS = [['min', 'Mínimo'], ['exc', 'Excedente (R$/kg)'], ['adv', 'Advalorem'], ['ped', 'Pedágio'], ['tde', 'TDE']];

function rjTab() { return _rjTabelas.find(t => t.id === _rjSelId) || null; }
function rjGrupo(c) { return /EXPRES/i.test(c.servico) ? 'exp' : /ECONOM/i.test(c.servico) ? 'eco' : 'out'; }
function rjNum(id) { const el = document.getElementById(id); const v = el ? freteNum(el.value) : null; return v === null ? 0 : v; }
function rjR(v, d) { return Math.round(v * 10 ** d + 1e-9) / 10 ** d; }
const rjFmtPct = v => (v || v === 0) ? ancFmt(v, 2) + '%' : '';

// ---------- banco ----------
function rjChave() { return (MF.chaves && MF.chaves.reajustes) || `${(MF.cfg && MF.cfg.projeto) || 'motor'}_reajustes`; }
async function rjLerBanco() {
  try {
    const db = getDb(); if (!db) throw new Error('sem banco');
    const { data, error } = await db.from('app_config').select('value').eq('key', rjChave()).maybeSingle();
    if (error) throw error;
    return Array.isArray(data && data.value) ? data.value : [];
  } catch (e) {
    _rjLocal = true;
    try { return JSON.parse(localStorage.getItem('mf_' + rjChave()) || '[]'); } catch (e2) { return []; }
  }
}
async function rjGravarBanco(lista) {
  if (!_rjLocal && await cadPodeEditar()) {
    const { error } = await getDb().from('app_config').upsert({ key: rjChave(), value: lista, updated_at: new Date().toISOString() });
    if (error) throw error;
    return 'banco';
  }
  _rjLocal = true;
  localStorage.setItem('mf_' + rjChave(), JSON.stringify(lista));
  return 'navegador';
}
const rjSalvas = () => _rjTabelas.filter(t => t.salva !== false).map(t => { const { salva, _v, ...o } = t; return o; });

async function ancRjCarregar() {
  if (_rjCarregou) return;
  _rjCarregou = true;
  const naoSalvas = _rjTabelas.filter(x => x.salva === false);   // importada antes de a lista chegar do banco
  _rjTabelas = (await rjLerBanco()).map(x => ({ ...x, salva: true })).concat(naoSalvas);
  if (!_rjSelId && _rjTabelas.length) _rjSelId = _rjTabelas[0].id;
  rjMontarSeletor();
  ancRjAtualizar();
}

// ---------- importação da tabela ----------
function rjColunas(hd) {
  const n = hd.map(x => freteNorm(x)), ach = f => n.findIndex(f);
  return { id: ach(h => h.startsWith('ID')), zona: ach(h => h === 'DESTINO'), cidade: ach(h => h === 'CIDADE'), prazo: ach(h => h.startsWith('PRAZO')),
    min: ach(h => h.startsWith('FRETE M')), exc: ach(h => h.startsWith('EXCEDENTE')), adv: ach(h => h.startsWith('ADVAL')),
    ped: ach(h => h.startsWith('PED')), tde: ach(h => h === 'TDE' || h.startsWith('TDE')), hMin: n.find(h => h.startsWith('FRETE M')) || '', hPed: n.find(h => h.startsWith('PED')) || '' };
}
function rjKg(h, padrao) { const m = /(\d+)\s*KG/i.exec(h || ''); return m ? +m[1] : padrao; }

async function ancRjImportar(input) {
  const f = input.files && input.files[0]; input.value = '';
  if (!f) return;
  const info = document.getElementById('rj-info');
  try {
    if (!window.XLSX) await mfCarregarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const wb = window.XLSX.read(await f.arrayBuffer(), { type: 'array' });
    const abas = wb.SheetNames.map(nm => window.XLSX.utils.sheet_to_json(wb.Sheets[nm], { header: 1, raw: true, defval: '' }));
    let zonasAoa = null, cidAoa = null;
    abas.forEach(a => { const c = rjColunas(a[0] || []); if (c.cidade >= 0 && c.zona >= 0) cidAoa = cidAoa || a; else if (c.zona >= 0 && c.min >= 0) zonasAoa = zonasAoa || a; });
    if (!zonasAoa && cidAoa) zonasAoa = cidAoa;   // só a aba por cidade: as zonas saem dela
    if (!zonasAoa) throw new Error('Não achei as colunas da tabela (DESTINO, FRETE MÍNIMO, EXCEDENTE, ADVALOREM, PEDÁGIO, TDE). Use o Excel "extraído do Brudam" por trecho.');
    const ch = rjColunas(zonasAoa[0]);
    const franquia = rjKg(ch.hMin, 50), fracao = rjKg(ch.hPed, 100);
    const adv = v => { const x = freteNum(v) || 0; return x > 0.05 ? x / 100 : x; };   // 0,0045 = 0,45% (se vier 0,45, é percentual)
    const zonas = [];
    for (let i = 1; i < zonasAoa.length; i++) {
      const r = zonasAoa[i], nome = String(r[ch.zona] ?? '').trim(); if (!nome || zonas.some(z => z.nome === nome)) continue;
      zonas.push({ id: ch.id >= 0 ? String(r[ch.id] ?? '') : '', nome, prazo: ch.prazo >= 0 ? (freteNum(r[ch.prazo]) || 0) : 0, franquia, fracao,
        minimo: freteNum(r[ch.min]) || 0, exc: freteNum(r[ch.exc]) || 0, adv: adv(r[ch.adv]), ped: freteNum(r[ch.ped]) || 0, tde: ch.tde >= 0 ? (freteNum(r[ch.tde]) || 0) : 0 });
    }
    if (!zonas.length) throw new Error('A tabela não tem nenhuma zona.');
    const cidades = {}; let nCid = 0;
    if (cidAoa) {
      const cc = rjColunas(cidAoa[0]);
      for (let i = 1; i < cidAoa.length; i++) {
        const r = cidAoa[i], cid = String(r[cc.cidade] ?? '').trim(), zn = String(r[cc.zona] ?? '').trim(); if (!cid || !zn) continue;
        if (!zonas.some(z => z.nome === zn)) continue;
        const p = ancDestinoPartes(cid), k = ancChaveCidade(p.cidade, p.uf);
        if (!cidades[k]) cidades[k] = zn; else if (![].concat(cidades[k]).includes(zn)) cidades[k] = [].concat(cidades[k], zn);   // cidade em mais de uma zona (ex.: capital e zona 1)
        nCid++;
      }
    }
    const m = /TABELA\s*(\d+)/i.exec(f.name);
    const t = { id: novoId(), nome: m ? 'Tabela ' + m[1] : f.name.replace(/\.[^.]+$/, ''), arquivo: f.name, importadoEm: new Date().toISOString().slice(0, 10), franquia, fracao, zonas, cidades, salva: false };
    _rjTabelas.push(t); _rjSelId = t.id; _rjPrepKey = '';
    info.style.color = '#64748b';
    rjMontarSeletor(); ancAplicar();
    info.innerHTML += ` <b style="color:#b45309">Tabela ainda não salva — clique em "Salvar tabela".</b>`;
  } catch (e) { info.style.color = '#b91c1c'; info.textContent = 'Erro: ' + e.message; }
}

function rjMontarSeletor() {
  const sel = document.getElementById('rj-sel'); if (!sel) return;
  sel.innerHTML = '<option value="">— escolha ou importe uma tabela —</option>' + _rjTabelas.map(t => `<option value="${cadEsc(t.id)}"${t.id === _rjSelId ? ' selected' : ''}>${cadEsc(t.nome)}${t.salva === false ? ' (não salva)' : ''}</option>`).join('');
  const t = rjTab();
  document.getElementById('rj-nome').value = t ? t.nome : '';
  const info = document.getElementById('rj-info');
  info.innerHTML = t ? `${t.zonas.length} zonas, ${Object.keys(t.cidades).length} cidades · franquia ${t.franquia} kg · pedágio por ${t.fracao} kg · arquivo "${cadEsc(t.arquivo || '')}" (${cadEsc(t.importadoEm || '')})` + (_rjLocal ? ' · <span style="color:#b45309">salva só neste navegador (sem permissão de edição no banco)</span>' : '') : '';
}
function ancRjSelecionar(id) { _rjSelId = id; _rjAjZona = {}; _rjPrepKey = ''; rjMontarSeletor(); ancAplicar(); }
function ancRjNome(v) { const t = rjTab(); if (t) { t.nome = v.trim() || t.nome; rjMontarSeletor(); } }
async function ancRjSalvar() {
  const t = rjTab(), info = document.getElementById('rj-info');
  if (!t) { info.style.color = '#b91c1c'; info.textContent = 'Importe uma tabela primeiro.'; return; }
  try {
    t.salva = true;
    const onde = await rjGravarBanco(rjSalvas());
    rjMontarSeletor();
    info.innerHTML += ` <b style="color:#15803d">✔ Tabela salva ${onde === 'banco' ? 'no banco' : 'neste navegador'}.</b>`;
  } catch (e) { t.salva = false; info.style.color = '#b91c1c'; info.textContent = 'Erro ao salvar: ' + e.message; }
}
async function ancRjExcluir() {
  const t = rjTab(); if (!t) return;
  if (!confirm(`Excluir a tabela "${t.nome}"?`)) return;
  _rjTabelas = _rjTabelas.filter(x => x !== t); _rjSelId = _rjTabelas.length ? _rjTabelas[0].id : ''; _rjPrepKey = '';
  try { await rjGravarBanco(rjSalvas()); } catch (e) { document.getElementById('rj-info').textContent = 'Erro ao excluir: ' + e.message; }
  rjMontarSeletor(); ancAplicar();
}

// ---------- cálculo ----------
// frete sem ICMS de um CT-e numa zona (z pode ser a tabela atual ou a reajustada)
function rjSub(z, c, comTde) {
  const fr = z.fracao || 100;
  return z.minimo + Math.max(0, c.peso - z.franquia) * z.exc + c.nf * z.adv + Math.ceil(c.peso / fr - 1e-9) * z.ped + (comTde ? (z.tde || 0) : 0);
}
// conciliação de um CT-e com a tabela atual
function rjBase(c, t, zmap, tol) {
  const p = ancDestinoPartes(c.destino), zs = [].concat(t.cidades[ancChaveCidade(p.cidade, p.uf)] || []).map(n => zmap.get(n)).filter(Boolean);
  const o = { zona: '', z: null, st: 'sem' };
  if (!zs.length) return o;
  o.zona = zs[0].nome; o.z = zs[0];
  if (!(c.frete > 0)) return o;
  o.a = Math.min(.6, Math.max(0, c.icms / c.frete)); o.ti = c.imposto / c.frete; o.tc = c.comis / c.frete;
  o.fixo = c.frete - c.lucro - c.icms - c.imposto - c.comis;   // custos que não acompanham o frete (coleta, entrega, transf., seguro, outros...)
  // cidade em mais de uma zona: vale a zona cujo cálculo mais se aproxima do frete real
  let melhor = null;
  zs.forEach(z => (z.tde > 0 ? [true, false] : [false]).forEach(v => {
    const f = rjSub(z, c, v) / (1 - o.a), d = f - c.frete;
    if (!melhor || Math.abs(d) < Math.abs(melhor.d)) melhor = { z, v, f, d };
  }));
  o.z = melhor.z; o.zona = melhor.z.nome; o.tde = melhor.v; o.f0 = melhor.f; o.dif = melhor.d;
  o.st = Math.abs(melhor.d) <= tol ? (melhor.z.tde > 0 && !melhor.v ? 'oksem' : 'ok') : 'div';
  return o;
}
function rjPreparar() {
  const t = rjTab(); if (!t) return false;
  const tol = Math.abs(freteNum((document.getElementById('rj-tol') || {}).value) ?? 0.10);
  const key = `${t.id}|${tol}|${_ancLinhas.length}`;
  if (key === _rjPrepKey) return true;
  const zmap = new Map(t.zonas.map(z => [z.nome, z]));
  _ancLinhas.forEach(c => { c._rj = rjBase(c, t, zmap, tol); });
  _rjPrepKey = key;
  return true;
}
// tabela reajustada: valores arredondados como se digita no Brudam (2 casas; advalorem 5 casas)
function rjNovaTabela(t) {
  const out = {};
  t.zonas.forEach(z => {
    const e = 1 + (_rjAjZona[z.nome] || 0) / 100, r = (v, pct, d) => rjR(v * (1 + pct / 100) * e, d);
    out[z.nome] = { ...z, minimo: r(z.minimo, _rjAj.min, 2), exc: r(z.exc, _rjAj.exc, 2), adv: r(z.adv, _rjAj.adv, 5), ped: r(z.ped, _rjAj.ped, 2), tde: z.tde ? r(z.tde, _rjAj.tde, 2) : 0 };
  });
  return out;
}
// frete e líquido novos de um CT-e
function rjAvalia(c, nova) {
  const o = c._rj;
  if (!o || !o.z || o.st === 'sem' || (o.st === 'div' && _rjDiv === 'manter')) return { F1: c.frete, L1: c.lucro, mod: false };
  const f1 = rjSub(nova[o.zona], c, o.tde) / (1 - o.a);
  let F1 = o.st === 'div' ? (o.f0 > 0 ? c.frete * f1 / o.f0 : c.frete) : c.frete + (f1 - o.f0);   // conciliados: soma só a variação (mantém o frete real)
  F1 = rjR(F1, 2);
  return { F1, L1: F1 * (1 - o.a - o.ti - o.tc) - o.fixo, mod: true };
}
function rjAgregar(nova) {
  const mk = () => ({ n: 0, F0: 0, L0: 0, F1: 0, L1: 0, A1: 0, B1: 0, peso: 0 });
  const g = { eco: mk(), exp: mk(), out: mk(), total: mk() }, zonas = {}, cont = { ok: 0, oksem: 0, div: 0, sem: 0 };
  _ancBase.forEach(c => {
    const o = c._rj || { st: 'sem' }; cont[o.st]++;
    const r = rjAvalia(c, nova), k = o.z && !(o.st === 'div' && _rjDiv === 'manter') ? (o.st === 'div' ? c.frete : o.f0) : 0;
    const alvos = [g[rjGrupo(c)], g.total];
    if (o.zona && o.z) { zonas[o.zona] = zonas[o.zona] || mk(); alvos.push(zonas[o.zona]); }
    alvos.forEach(a => { a.n++; a.F0 += c.frete; a.L0 += c.lucro; a.F1 += r.F1; a.L1 += r.L1; a.peso += c.peso; if (k) { a.B1 += k; a.A1 += k * (1 - o.a - o.ti - o.tc); } });
  });
  return { g, zonas, cont };
}
// reajuste uniforme (todos os itens) que leva o grupo à margem m (fração): (L0 + A1 x) / (F0 + B1 x) = m
function rjSugestao(a, m) {
  const den = a.A1 - m * a.B1;
  return Math.abs(den) < 1e-9 ? null : (m * a.F0 - a.L0) / den * 100;
}

// Margem real do grupo com reajuste uniforme de x% (usa a tabela arredondada, como será digitada no Brudam)
function rjMargemGrupo(chave, x) {
  const salvo = { ..._rjAj }; RJ_ITENS.forEach(([k]) => { _rjAj[k] = x; });
  const nova = rjNovaTabela(rjTab()); Object.assign(_rjAj, salvo);
  let F = 0, L = 0;
  _ancBase.forEach(c => { if (rjGrupo(c) !== chave) return; const r = rjAvalia(c, nova); F += r.F1; L += r.L1; });
  return F ? L / F : 0;
}
// sugestão = fórmula fechada, corrigida pelo efeito do arredondamento dos valores da tabela (2 passadas)
function rjSugestaoReal(chave, a, m) {
  let x = rjSugestao(a, m); if (x === null) return null;
  const alvo = x;
  for (let i = 0; i < 2; i++) { const xa = rjSugestao(a, rjMargemGrupo(chave, x)); if (xa === null) break; x += alvo - xa; }
  return x;
}

// ---------- tela ----------
function ancRjMudou() { _rjAj.min = rjNum('rj-min'); _rjAj.exc = rjNum('rj-exc'); _rjAj.adv = rjNum('rj-adv'); _rjAj.ped = rjNum('rj-ped'); _rjAj.tde = rjNum('rj-tde'); ancRjMeta(); }
function ancRjMeta() {
  _rjMeta.eco = [rjNum('rj-eco-min'), rjNum('rj-eco-max')]; _rjMeta.exp = [rjNum('rj-exp-min'), rjNum('rj-exp-max')];
  _rjDiv = document.getElementById('rj-div').value; ancRjAtualizar();
}
function ancRjTodos(v) { RJ_ITENS.forEach(([k]) => { document.getElementById('rj-' + k).value = v; }); ancRjMudou(); }
function ancRjUsar(x) { ancRjTodos(String(rjR(x, 2)).replace('.', ',')); document.getElementById('rj-todos').value = String(rjR(x, 2)).replace('.', ','); }
function ancRjZerar() { document.getElementById('rj-todos').value = ''; _rjAjZona = {}; ancRjTodos(''); }
function ancRjZona(zona, v) { const x = freteNum(v) || 0; if (x) _rjAjZona[zona] = x; else delete _rjAjZona[zona]; ancRjAtualizar(); }
function ancRjAtualizar() { if (_ancAba === 'reaj') ancRenderReaj(); }

function ancRenderReaj() {
  const box = document.getElementById('rj-res'); if (!box) return;
  ancRjCarregar();
  const t = rjTab();
  if (!t) { box.innerHTML = '<div class="table-card" style="font-size:.84rem;color:#64748b">Importe a tabela de venda do cliente (Excel do Brudam por trecho, com a aba "Por Cidade") e a tela 147 do histórico. Depois informe o reajuste para ver o impacto.</div>'; return; }
  if (!_ancLinhas.length) { box.innerHTML = '<div class="table-card" style="font-size:.84rem;color:#64748b">Importe a tela 147 (histórico) acima para recalcular.</div>'; return; }
  rjPreparar();
  const nova = rjNovaTabela(t), { g, zonas, cont } = rjAgregar(nova);
  const R = 'text-align:right', mg = (L, F) => F ? L / F : 0, verm = v => v < 0 ? 'color:#dc2626;' : '';
  const int = v => ancFmt(Math.round(v) || 0, 0);
  const nTab = cont.ok + cont.oksem + cont.div, pc = n => nTab ? ' (' + ancFmt(n / nTab * 100, 0) + '%)' : '';

  // 1) conciliação
  const card = (rot, val, cor, dica) => `<div class="aud-card" title="${cadEsc(dica || '')}"><div class="aud-card-rot">${rot}</div><div class="aud-card-val" style="color:${cor}">${val}</div></div>`;
  let h = `<div class="table-card" style="margin-bottom:12px"><h3 style="margin-bottom:8px">1. Conferência da tabela com o histórico (sem reajuste)</h3>
    <div class="aud-resumo">${card('CT-e na análise', _ancBase.length, '#1e293b')}${card('Confere com a tabela', cont.ok + pc(cont.ok), '#15803d', 'Frete real = tabela (com TDE quando a zona tem), dentro da tolerância')}
    ${card('Confere sem TDE', cont.oksem + pc(cont.oksem), '#15803d', 'A zona tem TDE, mas o CT-e foi cobrado sem ela')}${card('Divergentes', cont.div + pc(cont.div), cont.div ? '#b45309' : '#15803d', 'Frete real diferente da tabela: desconto, cotação, outra tabela, trecho invertido...')}
    ${card('Cidade fora da tabela', cont.sem, cont.sem ? '#b45309' : '#15803d', 'Destino que não está na aba Por Cidade: fica fora do reajuste')}</div>
    <div style="font-size:.76rem;color:#64748b;margin-top:6px">Só os CT-e que conferem são recalculados pela tabela. ${_rjDiv === 'manter' ? 'Os divergentes e os de cidade fora da tabela <b>ficam sem reajuste</b> (o impacto abaixo é o mínimo).' : 'Os divergentes recebem a <b>mesma variação %</b> que a tabela dá para o CT-e.'} <a style="color:var(--primary-light);cursor:pointer;text-decoration:underline" onclick="ancRjExportarConc()">Exportar a conferência (Excel)</a></div></div>`;

  // 2) resultado atual x novo por serviço
  const linha = (nome, a, meta, key) => {
    if (!a.n) return '';
    const m0 = mg(a.L0, a.F0), m1 = mg(a.L1, a.F1);
    let st = '', sug = '';
    if (meta) {
      const [mi, ma] = meta, p = m1 * 100;
      st = p < mi - 1e-9 ? `<span style="color:#dc2626;font-weight:700">🔴 abaixo da meta</span>` : p > ma + 1e-9 ? `<span style="color:#b45309;font-weight:700">🟡 acima da meta</span>` : `<span style="color:#15803d;font-weight:700">🟢 dentro da meta</span>`;
      const f = (m, rot) => { const x = rjSugestaoReal(key, a, m / 100); return x === null ? '' : `<a style="cursor:pointer;color:var(--primary-light);text-decoration:underline" title="Aplica esse reajuste em todos os itens da tabela" onclick="ancRjUsar(${x.toFixed(4)})">${rot}: ${x > 0 ? '+' : ''}${ancFmt(x, 2)}%</a>`; };
      sug = [f(mi, mi + '%'), f((mi + ma) / 2, 'meio'), f(ma, ma + '%')].filter(Boolean).join(' · ');
    }
    const meta_t = meta ? `${meta[0]}–${meta[1]}%` : '—';
    return `<tr${key === 'total' ? ' style="font-weight:700;background:#eef2f7"' : ''}><td>${nome}</td><td style="${R}">${a.n}</td><td style="${R}">${int(a.F0)}</td><td style="${R};${verm(a.L0)}">${int(a.L0)}</td><td style="${R};${verm(m0)}">${ancPct(m0)}</td>
      <td style="${R};border-left:1px solid #e2e8f0">${int(a.F1)}</td><td style="${R};${verm(a.L1)}">${int(a.L1)}</td><td style="${R};${verm(m1)}">${ancPct(m1)}</td>
      <td style="${R};font-weight:700;color:${a.L1 - a.L0 >= 0 ? '#15803d' : '#dc2626'}">${(a.L1 - a.L0 >= 0 ? '+' : '') + int(a.L1 - a.L0)}</td><td style="${R}">${a.F0 ? ancFmt((a.F1 / a.F0 - 1) * 100, 2) + '%' : ''}</td>
      <td style="${R}">${meta_t}</td><td>${st}</td><td style="white-space:normal">${sug}</td></tr>`;
  };
  h += `<div class="table-card" style="margin-bottom:12px;overflow-x:auto"><h3 style="margin-bottom:8px">2. Resultado atual × com o reajuste</h3>
    <table class="anc-compacta"><thead><tr><th rowspan="2" style="vertical-align:bottom">Serviço</th><th rowspan="2" style="${R};vertical-align:bottom">CT-e</th><th colspan="3" style="text-align:center;border-left:1px solid #fff">Atual</th><th colspan="3" style="text-align:center;border-left:1px solid #fff">Com o reajuste</th><th colspan="2" style="text-align:center;border-left:1px solid #fff">Ganho</th><th rowspan="2" style="${R};vertical-align:bottom">Meta margem</th><th rowspan="2" style="vertical-align:bottom">Situação</th><th rowspan="2" style="vertical-align:bottom">Reajuste p/ chegar na meta (todos os itens)</th></tr>
    <tr><th style="${R}">Faturamento</th><th style="${R}">Líquido</th><th style="${R}">Margem</th><th style="${R}">Faturamento</th><th style="${R}">Líquido</th><th style="${R}">Margem</th><th style="${R}">Líquido (R$)</th><th style="${R}">Frete %</th></tr></thead><tbody>` +
    linha(RJ_GRUPOS.eco, g.eco, _rjMeta.eco, 'eco') + linha(RJ_GRUPOS.exp, g.exp, _rjMeta.exp, 'exp') + linha(RJ_GRUPOS.out, g.out, null, 'out') + linha('Total', g.total, null, 'total') +
    `</tbody></table><div style="font-size:.72rem;color:#64748b;margin-top:6px">Líquido novo = frete novo − custos (coleta, entrega, transferência, seguro, outros: não mudam) − ICMS, impostos e comissão (acompanham o frete). Não considera perda de volume com o aumento. Clique numa sugestão para aplicar o reajuste em todos os itens.</div></div>`;

  // 3) por zona
  const zl = t.zonas.filter(z => zonas[z.nome]).sort((a, b) => zonas[b.nome].n - zonas[a.nome].n);
  h += `<div class="table-card" style="margin-bottom:12px;overflow-x:auto"><h3 style="margin-bottom:8px">3. Por zona da tabela (reajuste extra por zona, em %)</h3><table class="anc-compacta"><thead><tr><th>Zona</th><th style="${R}">CT-e</th><th style="${R}">Fat. atual</th><th style="${R}">Margem atual</th><th style="${R}">Extra %</th><th style="${R}">Fat. novo</th><th style="${R}">Margem nova</th><th style="${R}">Ganho (R$)</th></tr></thead><tbody>` +
    zl.map(z => { const a = zonas[z.nome], m0 = mg(a.L0, a.F0), m1 = mg(a.L1, a.F1);
      return `<tr><td>${cadEsc(z.nome)}</td><td style="${R}">${a.n}</td><td style="${R}">${int(a.F0)}</td><td style="${R};${verm(m0)}">${ancPct(m0)}</td>
        <td style="${R}"><input type="text" class="rj-pct" value="${_rjAjZona[z.nome] ? String(_rjAjZona[z.nome]).replace('.', ',') : ''}" placeholder="0" onchange="ancRjZona(this.getAttribute('data-z'),this.value)" data-z="${cadEsc(z.nome)}"></td>
        <td style="${R}">${int(a.F1)}</td><td style="${R};${verm(m1)}">${ancPct(m1)}</td><td style="${R};color:${a.L1 - a.L0 >= 0 ? '#15803d' : '#dc2626'}">${(a.L1 - a.L0 >= 0 ? '+' : '') + int(a.L1 - a.L0)}</td></tr>`; }).join('') + '</tbody></table></div>';

  // 4) nova tabela
  h += `<div class="table-card" style="overflow-x:auto"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h3 style="margin:0">4. Tabela reajustada (valores arredondados como no Brudam)</h3><button class="cad-btn" type="button" style="background:var(--green)" onclick="ancRjExportarTabela()">📥 Exportar tabela reajustada (Excel)</button></div>
    <table class="anc-compacta"><thead><tr><th>Zona</th><th style="${R}">Mínimo</th><th style="${R}">Excedente R$/kg</th><th style="${R}">Advalorem</th><th style="${R}">Pedágio</th><th style="${R}">TDE</th></tr></thead><tbody>` +
    t.zonas.map(z => { const n = nova[z.nome], td = (a, b, d, pct) => { const ch = Math.abs(a - b) > 1e-9; return `<td style="${R}">${ch ? `<span style="color:#94a3b8;text-decoration:line-through">${pct ? ancFmt(a * 100, 3) + '%' : ancFmt(a, d)}</span> <b>${pct ? ancFmt(b * 100, 3) + '%' : ancFmt(b, d)}</b>` : (pct ? ancFmt(a * 100, 3) + '%' : (a || a === 0 ? ancFmt(a, d) : ''))}</td>`; };
      return `<tr><td>${cadEsc(z.nome)}</td>${td(z.minimo, n.minimo, 2)}${td(z.exc, n.exc, 2)}${td(z.adv, n.adv, 5, true)}${td(z.ped, n.ped, 2)}${z.tde ? td(z.tde, n.tde, 2) : '<td></td>'}</tr>`; }).join('') + '</tbody></table></div>';
  box.innerHTML = h;
}

// ---------- exportações ----------
async function ancRjExportarTabela() {
  const t = rjTab(); if (!t) return;
  if (!window.XLSX) await mfCarregarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
  const nova = rjNovaTabela(t), cab = ['ID TRECHO', 'DESTINO', 'PRAZO (dias)', `FRETE MÍNIMO até ${t.franquia} kg (R$)`, `EXCEDENTE acima ${t.franquia} kg (R$/kg)`, 'ADVALOREM (%)', `PEDÁGIO (R$/${t.fracao}kg)`, 'TDE (R$)'];
  const zon = [cab].concat(t.zonas.map(z => { const n = nova[z.nome]; return [z.id ? (+z.id || z.id) : '', z.nome, z.prazo, n.minimo, n.exc, n.adv, n.ped, n.tde || '']; }));
  const cid = [['CIDADE'].concat(cab.slice(1))];
  Object.entries(t.cidades).forEach(([k, zns]) => [].concat(zns).forEach(zn => { const z = nova[zn]; if (!z) return; const [nome, uf] = k.split('|'); cid.push([nome + (uf ? ' - ' + uf : ''), zn, z.prazo, z.minimo, z.exc, z.adv, z.ped, z.tde || '']); }));
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(zon), (t.nome || 'Tabela').slice(0, 31));
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(cid), 'Por Cidade');
  window.XLSX.writeFile(wb, `${t.nome} - reajustada.xlsx`);
}
async function ancRjExportarConc() {
  const t = rjTab(); if (!t || !_ancBase.length) return;
  rjPreparar();
  if (!window.XLSX) await mfCarregarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
  const nome = { ok: 'Confere', oksem: 'Confere sem TDE', div: 'Divergente', sem: 'Cidade fora da tabela' };
  const aoa = [['Minuta', 'Data', 'Cliente', 'Serviço', 'Destino', 'Zona na tabela', 'Peso', 'Valor NF', 'Frete real', 'Frete pela tabela', 'Diferença', 'Situação']];
  _ancBase.forEach(c => { const o = c._rj || { st: 'sem' }; aoa.push([c.minuta, c.data, c.cliente, c.servico, c.destino, o.zona || '', c.peso, c.nf, c.frete, o.f0 === undefined ? '' : rjR(o.f0, 2), o.dif === undefined ? '' : rjR(-o.dif, 2), nome[o.st]]); });
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), 'Conferencia');
  window.XLSX.writeFile(wb, 'conferencia_tabela.xlsx');
}
