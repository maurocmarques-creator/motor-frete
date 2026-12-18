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

let _rjTabelas = [];          // tabela(s) em uso nesta sessão (a importada ou a da análise aberta)
let _rjSelId = '';
let _rjLocal = false;         // true = sem permissão/banco: análises só neste navegador
let _rjAnalises = [];         // índice das análises salvas: [{ id, nome, tabela, cte, zonas, atualizadoEm }]
let _rjAnaliseId = '';        // análise salva que está aberta ('' = ainda não salva)
let _rjLegado = [];           // tabelas salvas na v1.5.0 (sem histórico): aparecem no menu como "só tabela"
const _rjAj = { min: 0, exc: 0, adv: 0, ped: 0, tde: 0 };   // reajuste (%) por item da tabela
let _rjAjZona = {};           // reajuste (%) próprio de cada zona, por item: { zona: { min, exc, adv, ped, tde } }; item sem valor usa o geral
let _rjDiv = 'manter';        // CT-e que não conferem: 'manter' (fora do reajuste) | 'prop' (mesma variação %)
const _rjMeta = { eco: [10, 15], exp: [15, 20] };            // margem alvo (%) por serviço: mínimo e máximo
let _rjPrepKey = '';
let _rjPct = { eco: null, exp: null };   // variação do frete (%) de cada serviço no cálculo atual
let _rjModelo = null;                    // modelo da proposta (.docx) guardado: { nome, b64 }
const RJ_GRUPOS = { eco: 'Econômico', exp: 'Expresso', out: 'Outros serviços' };
const RJ_ITENS = [['min', 'Mínimo'], ['exc', 'Excedente (R$/kg)'], ['adv', 'Advalorem'], ['ped', 'Pedágio'], ['tde', 'TDE']];

function rjTab() { return _rjTabelas.find(t => t.id === _rjSelId) || null; }
function rjGrupo(c) { return /EXPRES/i.test(c.servico) ? 'exp' : /ECONOM/i.test(c.servico) ? 'eco' : 'out'; }
function rjNum(id) { const el = document.getElementById(id); const v = el ? freteNum(el.value) : null; return v === null ? 0 : v; }
function rjR(v, d) { return Math.round(v * 10 ** d + 1e-9) / 10 ** d; }
const rjFmtPct = v => (v || v === 0) ? ancFmt(v, 2) + '%' : '';

// ---------- banco ----------
// Uma análise salva = tabela do cliente + histórico (tela 147) + relatório de frete mínimo + minutas desmarcadas + filtros e reajuste.
// Cada análise é um documento próprio (<projeto>_analise_<id>, comprimido) e há um índice leve (<projeto>_analises) para o menu.
function rjProj() { return (MF.cfg && MF.cfg.projeto) || 'motor'; }
function rjChaveIdx() { return (MF.chaves && MF.chaves.analises) || `${rjProj()}_analises`; }
function rjChaveDados(id) { return `${rjChaveIdx()}_${id}`; }
function rjChaveLegado() { return (MF.chaves && MF.chaves.reajustes) || `${rjProj()}_reajustes`; }
async function rjLer(chave, vazio) {
  try {
    const db = getDb(); if (!db) throw new Error('sem banco');
    const { data, error } = await db.from('app_config').select('value').eq('key', chave).maybeSingle();
    if (error) throw error;
    if (data && data.value !== undefined && data.value !== null) return data.value;
    const loc = localStorage.getItem('mf_' + chave);   // salvo só neste navegador (sem permissão de edição)
    return loc ? JSON.parse(loc) : vazio;
  } catch (e) {
    try { const loc = localStorage.getItem('mf_' + chave); return loc ? JSON.parse(loc) : vazio; } catch (e2) { return vazio; }
  }
}
async function rjGravar(chave, valor) {
  if (!_rjLocal && await cadPodeEditar()) {
    const { error } = await getDb().from('app_config').upsert({ key: chave, value: valor, updated_at: new Date().toISOString() });
    if (error) throw error;
    return 'banco';
  }
  _rjLocal = true;
  try { localStorage.setItem('mf_' + chave, JSON.stringify(valor)); } catch (e) { throw new Error('sem espaço neste navegador para guardar o histórico (peça permissão de edição para salvar no banco)'); }
  return 'navegador';
}
async function rjApagar(chave) {
  try { if (!_rjLocal && await cadPodeEditar()) { const { error } = await getDb().from('app_config').delete().eq('key', chave); if (error) throw error; } } catch (e) { /* segue */ }
  try { localStorage.removeItem('mf_' + chave); } catch (e) { /* segue */ }
}
// compressão (gzip + base64): o histórico de meses inteiros fica pequeno no banco
async function rjComprimir(obj) {
  const txt = JSON.stringify(obj);
  if (!window.CompressionStream) return { z: 0, d: obj };
  const buf = await new Response(new Blob([txt]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const u8 = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return { z: 'gzip', d: btoa(s) };
}
async function rjDescomprimir(pacote) {
  if (!pacote || pacote.z !== 'gzip') return pacote && pacote.d;
  const bin = atob(pacote.d), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const txt = await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(txt);
}

// menu "Análise de Tabela": uma entrada por análise salva
async function ancRjCarregarIndice() {
  _rjAnalises = await rjLer(rjChaveIdx(), []);
  _rjLegado = await rjLer(rjChaveLegado(), []);
  if (!Array.isArray(_rjAnalises)) _rjAnalises = [];
  if (!Array.isArray(_rjLegado)) _rjLegado = [];
  rjMontarMenu();
  ancRjModeloCarregar();
}
function rjMontarMenu() {
  const el = document.getElementById('mf-sub-analises'); if (!el) return;
  const item = (acao, rot, dica) => `<div class="mf-subitem" title="${cadEsc(dica || '')}" onclick="event.stopPropagation();${acao}">${rot}</div>`;
  const lista = _rjAnalises.slice().sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')).map(a => item(`ancRjAbrir('${a.id}')`, '📂 ' + cadEsc(a.nome), `${a.cte || 0} CT-e · salva em ${(a.atualizadoEm || '').slice(0, 10).split('-').reverse().join('/')}`))
    .concat(_rjLegado.map(l => item(`ancRjAbrir('${l.id}')`, '📂 ' + cadEsc(l.nome) + ' <small>(só tabela)</small>', 'Tabela salva sem histórico')));
  el.innerHTML = item('ancRjNova()', '➕ Nova análise') + (lista.length ? '<div style="border-top:1px solid var(--border);margin:4px 0"></div>' + lista.join('') : '<div style="padding:6px 16px;font-size:.74rem;color:#94a3b8">Nenhuma análise salva ainda</div>');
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
    _rjTabelas.push(t); _rjSelId = t.id; _rjAnaliseId = _rjAnaliseId || ''; _rjPrepKey = '';
    info.style.color = '#64748b';
    rjMontarSeletor(); ancAplicar();
    info.innerHTML += ` <b style="color:#b45309">Ainda não salva — clique em "Salvar análise" para guardar a tabela e o histórico.</b>`;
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
// "foto" de tudo o que a análise precisa para abrir sem importar nada
function rjSnapshot() {
  const t = rjTab(), q = id => document.getElementById(id), { salva, _v, ...tabela } = t;
  return { v: 1, tabela,
    linhas: _ancLinhas.map(({ zonas, _rj, ...o }) => o), hdr: _ancHdr, arquivos: _ancArquivos,
    fmin: { info: _ancFMinInfo, minutas: [..._ancFMin] }, desm: [..._ancDesm],
    filtros: { mes: q('anc-f-mes').value, excl: q('anc-f-excl').checked, sel: Object.fromEntries(Object.entries(_ancSel).map(([k, s]) => [k, [...s]])) },
    reaj: { aj: { ..._rjAj }, zona: { ..._rjAjZona }, div: _rjDiv, meta: { eco: [..._rjMeta.eco], exp: [..._rjMeta.exp] }, tol: q('rj-tol').value, fm: q('rj-fm').checked } };
}
async function ancRjSalvar() {
  const t = rjTab(), info = document.getElementById('rj-info');
  if (!t) { info.style.color = '#b91c1c'; info.textContent = 'Importe uma tabela primeiro.'; return; }
  try {
    const nome = (document.getElementById('rj-nome').value || t.nome).trim() || t.nome;
    t.nome = nome;
    let id = _rjAnaliseId;
    const outra = _rjAnalises.find(a => a.nome === nome && a.id !== id);
    if (outra) { if (!confirm(`Já existe uma análise salva com o nome "${nome}". Substituir?`)) return; id = outra.id; }
    if (!id) id = novoId();
    info.style.color = '#64748b'; info.textContent = 'Salvando a tabela e o histórico...';
    const pacote = await rjComprimir(rjSnapshot());
    const onde = await rjGravar(rjChaveDados(id), pacote);
    const entrada = { id, nome, tabela: t.nome, cte: _ancLinhas.length, zonas: t.zonas.length, atualizadoEm: new Date().toISOString() };
    _rjAnalises = _rjAnalises.filter(a => a.id !== id).concat(entrada);
    await rjGravar(rjChaveIdx(), _rjAnalises);
    if (_rjLegado.some(l => l.id === t.id)) { _rjLegado = _rjLegado.filter(l => l.id !== t.id); await rjGravar(rjChaveLegado(), _rjLegado); }   // migra a tabela da v1.5.0
    t.salva = true; _rjAnaliseId = id;
    rjMontarMenu(); rjMontarSeletor();
    document.getElementById('rj-info').innerHTML += ` <b style="color:#15803d">✔ Análise "${cadEsc(nome)}" salva ${onde === 'banco' ? 'no banco' : 'neste navegador'} (${_ancLinhas.length} CT-e). Para abrir depois: menu <i>Análise de Tabela</i>.</b>`;
  } catch (e) { info.style.color = '#b91c1c'; info.textContent = 'Erro ao salvar: ' + e.message; }
}
async function ancRjExcluir() {
  const t = rjTab(), info = document.getElementById('rj-info');
  if (!t && !_rjAnaliseId) return;
  const salva = _rjAnaliseId ? _rjAnalises.find(a => a.id === _rjAnaliseId) : null;
  if (!confirm(salva ? `Excluir a análise salva "${salva.nome}" (tabela e histórico)?` : `Tirar a tabela "${t.nome}" da tela?`)) return;
  try {
    if (salva) {
      await rjApagar(rjChaveDados(salva.id));
      _rjAnalises = _rjAnalises.filter(a => a.id !== salva.id); await rjGravar(rjChaveIdx(), _rjAnalises);
    } else if (t && _rjLegado.some(l => l.id === t.id)) {
      _rjLegado = _rjLegado.filter(l => l.id !== t.id); await rjGravar(rjChaveLegado(), _rjLegado);
    }
  } catch (e) { info.style.color = '#b91c1c'; info.textContent = 'Erro ao excluir: ' + e.message; return; }
  _rjTabelas = _rjTabelas.filter(x => x !== t); _rjSelId = _rjTabelas.length ? _rjTabelas[0].id : ''; _rjAnaliseId = ''; _rjPrepKey = '';
  rjMontarMenu(); rjMontarSeletor(); ancAplicar();
}

// abre uma análise salva: restaura tudo (tabela, histórico, frete mínimo, desmarcadas, filtros e reajuste) sem importar nada
async function ancRjAbrir(id) {
  mfMostrar('analise-custo');
  const info = document.getElementById('rj-info');
  const leg = _rjLegado.find(l => l.id === id);
  _ancAba = 'reaj';
  if (leg) {   // tabela da v1.5.0: só a tabela, o histórico segue o que estiver na tela
    _rjTabelas = [{ ...leg, salva: true }]; _rjSelId = leg.id; _rjAnaliseId = ''; _rjAjZona = {}; _rjPrepKey = '';
    rjMontarSeletor(); ancAplicar(); return;
  }
  try {
    info.style.color = '#64748b'; info.textContent = 'Abrindo a análise...';
    const pacote = await rjLer(rjChaveDados(id), null);
    const d = await rjDescomprimir(pacote);
    if (!d || !d.tabela) throw new Error('análise não encontrada');
    _ancLinhas = d.linhas.map(c => ({ ...c, zonas: [] })); _ancHdr = d.hdr || []; _ancArquivos = d.arquivos || []; _ancOrd = null;
    _ancFMin = new Set((d.fmin && d.fmin.minutas) || []); _ancFMinInfo = (d.fmin && d.fmin.info) || null; _ancDesm = new Set(d.desm || []);
    _rjTabelas = [{ ...d.tabela, salva: true }]; _rjSelId = d.tabela.id; _rjAnaliseId = id; _rjPrepKey = '';
    const rj = d.reaj || {}, q = i => document.getElementById(i);
    Object.assign(_rjAj, { min: 0, exc: 0, adv: 0, ped: 0, tde: 0 }, rj.aj || {}); _rjAjZona = Object.fromEntries(Object.entries(rj.zona || {}).map(([z, v]) => [z, typeof v === 'number' ? rjTodosItens(v) : { ...v }]));
    q('rj-todos').value = '';
    RJ_ITENS.forEach(([k]) => { q('rj-' + k).value = _rjAj[k] ? String(_rjAj[k]).replace('.', ',') : ''; });
    if (rj.meta) { q('rj-eco-min').value = rj.meta.eco[0]; q('rj-eco-max').value = rj.meta.eco[1]; q('rj-exp-min').value = rj.meta.exp[0]; q('rj-exp-max').value = rj.meta.exp[1]; }
    if (rj.tol !== undefined) q('rj-tol').value = rj.tol; q('rj-div').value = rj.div || 'manter'; q('rj-fm').checked = rj.fm !== false;
    await ancMontarZonas();                       // trechos (Cidaten) de cada destino
    ancMostrarArquivos(); ancMostrarFMin();
    ancMontarFiltros(true);
    const f = d.filtros || {};
    Object.keys(_ancSel).forEach(k => { _ancSel[k] = new Set((f.sel && f.sel[k]) || []); });
    ancMontarFiltros(false);
    if (f.mes) q('anc-f-mes').value = f.mes;
    if (f.excl !== undefined) q('anc-f-excl').checked = f.excl;
    rjMontarSeletor(); ancRjMudou(); ancAplicar();
    q('rj-info').innerHTML += ` <b style="color:#15803d">✔ Análise aberta: ${_ancLinhas.length} CT-e do histórico, sem importar nada.</b>`;
  } catch (e) { info.style.color = '#b91c1c'; info.textContent = 'Erro ao abrir: ' + e.message; }
}
function ancRjNova() {
  mfMostrar('analise-custo');
  ancLimpar();
  _rjTabelas = []; _rjSelId = ''; _rjAnaliseId = ''; _rjAjZona = {}; _rjPrepKey = '';
  document.getElementById('rj-todos').value = ''; ancRjTodos('');
  _ancAba = 'reaj'; rjMontarSeletor(); ancAplicar();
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
    const ov = _rjAjZona[z.nome] || {}, P = k => ov[k] !== undefined ? ov[k] : _rjAj[k], r = (v, k, d) => rjR(v * (1 + P(k) / 100), d);
    out[z.nome] = { ...z, minimo: r(z.minimo, 'min', 2), exc: r(z.exc, 'exc', 2), adv: r(z.adv, 'adv', 5), ped: r(z.ped, 'ped', 2), tde: z.tde ? r(z.tde, 'tde', 2) : 0 };
  });
  return out;
}
// zonas com a mesma tarifa (antes e depois do reajuste) ficam numa linha só
function rjGrupos(t, nova) {
  const m = new Map();
  t.zonas.forEach(z => {
    const n = nova[z.nome], k = [z.minimo, z.exc, z.adv, z.ped, n.minimo, n.exc, n.adv, n.ped].join('|');
    if (!m.has(k)) m.set(k, { z0: z, n, nomes: [], itens: [] });
    const g = m.get(k); g.nomes.push(z.nome); g.itens.push({ nome: z.nome, tde: n.tde || 0, tde0: z.tde || 0 });
  });
  return [...m.values()];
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

// Sugestão POR ZONA: reajuste (%) da zona que leva a margem dos CT-e daquele serviço na zona até a meta m (fração).
// Aplicar = preencher o reajuste da zona. Newton sobre a margem real (tabela arredondada).
function rjTodosItens(x) { return Object.fromEntries(RJ_ITENS.map(([k]) => [k, x])); }
function rjSugZona(t, zona, grupo, m) {
  const cts = _ancBase.filter(c => c._rj && c._rj.zona === zona && c._rj.z && rjGrupo(c) === grupo);
  if (!cts.length) return null;
  const aval = e => {
    const salvo = _rjAjZona[zona];
    _rjAjZona[zona] = rjTodosItens(e);
    const nova = rjNovaTabela(t);
    if (salvo !== undefined) _rjAjZona[zona] = salvo; else delete _rjAjZona[zona];
    let F = 0, L = 0; cts.forEach(c => { const r = rjAvalia(c, nova); F += r.F1; L += r.L1; });
    return L - m * F;   // zero = margem igual à meta
  };
  const e0 = aval(0), e10 = aval(10), inc = (e10 - e0) / 10;
  if (Math.abs(inc) < 1e-9) return null;
  let e = -e0 / inc;
  for (let i = 0; i < 2; i++) { const v = aval(e); const f = aval(e + 1); const s = f - v; if (Math.abs(s) < 1e-9) break; e -= v / s; }
  return isFinite(e) && e > -90 && e < 500 ? e : null;
}
function rjGrupoDominante(zona) {
  const n = { eco: 0, exp: 0 };
  _ancBase.forEach(c => { if (c._rj && c._rj.zona === zona && c._rj.z && rjGrupo(c) !== 'out') n[rjGrupo(c)] += c.frete; });
  return n.exp > n.eco ? 'exp' : n.eco > 0 ? 'eco' : '';
}
// preenche o Extra % de todas as zonas com a sugestão para o meio da meta do serviço predominante em cada uma
function ancRjSugerirZonas() {
  const t = rjTab(); if (!t) return;
  rjPreparar();
  const soSobe = document.getElementById('rj-up').checked, novo = {};
  t.zonas.forEach(z => {
    const g = rjGrupoDominante(z.nome); if (!g) return;
    const meta = _rjMeta[g], e = rjSugZona(t, z.nome, g, (meta[0] + meta[1]) / 2 / 100);
    if (e === null) return;
    novo[z.nome] = rjTodosItens(rjR(soSobe ? Math.max(0, e) : e, 2));
  });
  _rjAjZona = { ..._rjAjZona, ...novo }; ancRjAtualizar();
}
function ancRjLimparZonas() { _rjAjZona = {}; ancRjAtualizar(); }
function ancRjAplicarZona(zona, x) { _rjAjZona[zona] = rjTodosItens(rjR(x, 2)); ancRjAtualizar(); }

// ---------- tela ----------
function ancRjMudou(k) {
  if (k) Object.keys(_rjAjZona).forEach(z => { delete _rjAjZona[z][k]; if (!Object.keys(_rjAjZona[z]).length) delete _rjAjZona[z]; });   // o geral do item replica para todas as zonas
  _rjAj.min = rjNum('rj-min'); _rjAj.exc = rjNum('rj-exc'); _rjAj.adv = rjNum('rj-adv'); _rjAj.ped = rjNum('rj-ped'); _rjAj.tde = rjNum('rj-tde'); ancRjMeta(); }
function ancRjMeta() {
  _rjMeta.eco = [rjNum('rj-eco-min'), rjNum('rj-eco-max')]; _rjMeta.exp = [rjNum('rj-exp-min'), rjNum('rj-exp-max')];
  _rjDiv = document.getElementById('rj-div').value; ancRjAtualizar();
}
function ancRjTodos(v) { _rjAjZona = {}; RJ_ITENS.forEach(([k]) => { document.getElementById('rj-' + k).value = v; }); ancRjMudou(); }
function ancRjUsar(x) { ancRjTodos(String(rjR(x, 2)).replace('.', ',')); document.getElementById('rj-todos').value = String(rjR(x, 2)).replace('.', ','); }
function ancRjZerar() { document.getElementById('rj-todos').value = ''; _rjAjZona = {}; ancRjTodos(''); }
function ancRjZona(zona, k, v) {
  const x = String(v).trim() === '' ? null : freteNum(v), o = _rjAjZona[zona] || (_rjAjZona[zona] = {});
  if (x === null) delete o[k]; else o[k] = x;
  if (!Object.keys(o).length) delete _rjAjZona[zona];
  ancRjAtualizar();
}
function ancRjAtualizar() { if (_ancAba === 'reaj') ancRenderReaj(); }

function ancRenderReaj() {
  const box = document.getElementById('rj-res'); if (!box) return;
  const t = rjTab();
  if (!t) { box.innerHTML = '<div class="table-card" style="font-size:.84rem;color:#64748b">Importe a tabela de venda do cliente (Excel do Brudam por trecho, com a aba "Por Cidade") e a tela 147 do histórico. Depois informe o reajuste para ver o impacto.</div>'; return; }
  if (!_ancLinhas.length) { box.innerHTML = '<div class="table-card" style="font-size:.84rem;color:#64748b">Importe a tela 147 (histórico) acima para recalcular.</div>'; return; }
  rjPreparar();
  const nova = rjNovaTabela(t), { g, zonas, cont } = rjAgregar(nova);
  _rjPct = { eco: g.eco.F0 ? (g.eco.F1 / g.eco.F0 - 1) * 100 : null, exp: g.exp.F0 ? (g.exp.F1 / g.exp.F0 - 1) * 100 : null }; rjMostrarDicaProposta();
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
    <table class="anc-compacta"><thead><tr><th rowspan="2" style="vertical-align:bottom">Serviço</th><th rowspan="2" style="${R};vertical-align:bottom">CT-e</th><th colspan="3" style="text-align:center;border-left:1px solid #fff">Atual</th><th colspan="3" style="text-align:center;border-left:1px solid #fff">Com o reajuste</th><th colspan="2" style="text-align:center;border-left:1px solid #fff">Ganho</th><th rowspan="2" style="${R};vertical-align:bottom">Meta margem</th><th rowspan="2" style="vertical-align:bottom">Situação</th><th rowspan="2" style="vertical-align:bottom">Reajuste uniforme p/ chegar na meta (todas as zonas; veja o por zona abaixo)</th></tr>
    <tr><th style="${R}">Faturamento</th><th style="${R}">Líquido</th><th style="${R}">Margem</th><th style="${R}">Faturamento</th><th style="${R}">Líquido</th><th style="${R}">Margem</th><th style="${R}">Líquido (R$)</th><th style="${R}">Frete %</th></tr></thead><tbody>` +
    linha(RJ_GRUPOS.eco, g.eco, _rjMeta.eco, 'eco') + linha(RJ_GRUPOS.exp, g.exp, _rjMeta.exp, 'exp') + linha(RJ_GRUPOS.out, g.out, null, 'out') + linha('Total', g.total, null, 'total') +
    `</tbody></table><div style="font-size:.72rem;color:#64748b;margin-top:6px">Líquido novo = frete novo − custos (coleta, entrega, transferência, seguro, outros: não mudam) − ICMS, impostos e comissão (acompanham o frete). Não considera perda de volume com o aumento. Clique numa sugestão para aplicar o reajuste em todos os itens.</div></div>`;

  // 3) por zona: resultado e sugestão de reajuste de cada zona (o reajuste pode ser diferente por zona)
  const zl = t.zonas.slice().sort((a, b) => ((zonas[b.nome] || {}).n || 0) - ((zonas[a.nome] || {}).n || 0));
  const sugZ = z => ['eco', 'exp'].map(gr => {
    const nz = _ancBase.filter(c => c._rj && c._rj.zona === z.nome && c._rj.z && rjGrupo(c) === gr).length; if (!nz) return '';
    const meta = _rjMeta[gr], f = (m, rot) => { const e = rjSugZona(t, z.nome, gr, m / 100); return e === null ? '' : `<a style="cursor:pointer;color:var(--primary-light);text-decoration:underline" title="Preenche o reajuste desta zona" onclick="ancRjAplicarZona(this.getAttribute('data-z'),${e.toFixed(4)})" data-z="${cadEsc(z.nome)}">${rot}: ${e > 0 ? '+' : ''}${ancFmt(e, 2)}%</a>`; };
    return `<div><b>${RJ_GRUPOS[gr]}</b> (${nz}${nz < 5 ? ' ⚠' : ''}): ${[f(meta[0], meta[0] + '%'), f((meta[0] + meta[1]) / 2, 'meio'), f(meta[1], meta[1] + '%')].filter(Boolean).join(' · ')}</div>`;
  }).join('');
  h += `<div class="table-card" style="margin-bottom:12px;overflow-x:auto"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px"><h3 style="margin:0">3. Por zona da tabela — reajuste de cada zona</h3>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:.76rem"><label style="display:flex;align-items:center;gap:4px"><input id="rj-up" type="checkbox" ${document.getElementById('rj-up').checked ? 'checked' : ''}> só aumentar</label>
    <button class="cad-btn" type="button" style="padding:5px 10px;font-size:.76rem" onclick="ancRjSugerirZonas()">⚡ Sugerir por zona (meio da meta)</button>
    <button class="cad-btn" type="button" style="background:var(--gray);padding:5px 10px;font-size:.76rem" onclick="ancRjLimparZonas()">Todas voltam ao geral</button></div></div>
    <table class="anc-compacta"><thead><tr><th>Zona</th><th style="${R}">CT-e</th><th style="${R}">Fat. atual</th><th style="${R}">Margem atual</th><th>Sugestão p/ a meta (todos os itens da zona)</th>${RJ_ITENS.map(([k, n]) => `<th style="${R}" title="Reajuste % do item nesta zona. Vazio = usa o geral">${n.replace(' (R$/kg)', '')} %</th>`).join('')}<th style="${R}">Fat. novo</th><th style="${R}">Margem nova</th><th style="${R}">Ganho (R$)</th></tr></thead><tbody>` +
    zl.map(z => { const a = zonas[z.nome] || null, m0 = a ? mg(a.L0, a.F0) : 0, m1 = a ? mg(a.L1, a.F1) : 0;
      return `<tr><td>${cadEsc(z.nome)}</td><td style="${R}">${a ? a.n : 0}</td><td style="${R}">${a ? int(a.F0) : '—'}</td><td style="${R};${a ? verm(m0) : ''}">${a ? ancPct(m0) : '—'}</td>
        <td style="white-space:normal;line-height:1.25">${sugZ(z)}</td>
        ${RJ_ITENS.map(([k]) => { const ov = (_rjAjZona[z.nome] || {})[k], tem = ov !== undefined; return `<td style="${R}"><input type="text" class="rj-pct" value="${tem ? String(ov).replace('.', ',') : ''}" placeholder="${String(_rjAj[k]).replace('.', ',')}" style="${tem ? 'border-color:#2563eb;background:#eff6ff' : ''}" onchange="ancRjZona(this.getAttribute('data-z'),'${k}',this.value)" data-z="${cadEsc(z.nome)}"></td>`; }).join('')}
        <td style="${R}">${a ? int(a.F1) : '—'}</td><td style="${R};${a ? verm(m1) : ''}">${a ? ancPct(m1) : '—'}</td><td style="${R};${a ? 'color:' + (a.L1 - a.L0 >= 0 ? '#15803d' : '#dc2626') : ''}">${a ? (a.L1 - a.L0 >= 0 ? '+' : '') + int(a.L1 - a.L0) : '—'}</td></tr>`; }).join('') +
    `</tbody></table><div style="font-size:.72rem;color:#64748b;margin-top:6px">Cada zona tem os mesmos campos do topo (Mínimo, Excedente, Advalorem, Pedágio e TDE). O que você digita no topo ("Todos os itens" ou um item) replica para todas as zonas; depois é só alterar o item que precisa ser diferente em cada zona (fica azul; use valor negativo para desconto; apagar o campo devolve ao geral). A sugestão leva a margem dos CT-e daquele serviço, naquela zona, até a meta e preenche todos os itens da zona (⚠ = menos de 5 CT-e: amostra pequena). Zonas sem CT-e no histórico também podem ser reajustadas.</div></div>`;

  // 4) nova tabela
  h += `<div class="table-card" style="overflow-x:auto"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h3 style="margin:0">4. Tabela reajustada (valores arredondados como no Brudam)</h3><button class="cad-btn" type="button" style="background:var(--green)" onclick="ancRjExportarTabela()">📥 Exportar tabela reajustada (Excel)</button></div>
    <table class="anc-compacta"><thead><tr><th>Zonas (mesma tarifa na mesma linha; TDE ao lado da zona)</th><th style="${R}">Mínimo</th><th style="${R}">Excedente R$/kg</th><th style="${R}">Advalorem</th><th style="${R}">Pedágio</th></tr></thead><tbody>` +
    rjGrupos(t, nova).map(g => { const z = g.z0, n = g.n, td = (a, b, d, pct) => { const ch = Math.abs(a - b) > 1e-9; return `<td style="${R}">${ch ? `<span style="color:#94a3b8;text-decoration:line-through">${pct ? ancFmt(a * 100, 3) + '%' : ancFmt(a, d)}</span> ` : ''}<b>${pct ? ancFmt(b * 100, 3) + '%' : ancFmt(b, d)}</b></td>`; };
      const nomes = g.itens.map(i => cadEsc(i.nome) + (i.tde ? ` <small style="color:#64748b">(TDE ${Math.abs(i.tde - i.tde0) > 1e-9 ? `<span style="text-decoration:line-through">${ancFmt(i.tde0, 2)}</span> ` : ''}<b>${ancFmt(i.tde, 2)}</b>)</small>` : '')).join(' · ');
      return `<tr><td style="white-space:normal">${nomes}</td>${td(z.minimo, n.minimo, 2)}${td(z.exc, n.exc, 2)}${td(z.adv, n.adv, 5, true)}${td(z.ped, n.ped, 2)}</tr>`; }).join('') + '</tbody></table></div>';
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


// ---------- proposta comercial (modelo .docx) ----------
// O modelo da proposta (Word) é carregado uma vez e guardado (<projeto>_modelo_proposta). Ao gerar, os preços das tabelas
// ECONÔMICO e EXPRESSO são multiplicados pelo % de cada serviço (padrão: o reajuste calculado na análise) e o cabeçalho é preenchido.
const RJ_JSZIP = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
const RJ_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function rjChaveModelo() { return `${rjProj()}_modelo_proposta`; }
function rjB64(buf) { const u8 = new Uint8Array(buf); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function rjB64Buf(b64) { const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8.buffer; }
async function ancRjModeloCarregar() {
  try { const m = await rjLer(rjChaveModelo(), null); _rjModelo = m && m.b64 ? m : null; } catch (e) { _rjModelo = null; }
  rjMostrarDicaProposta();
}
function rjMostrarDicaProposta() {
  const m = document.getElementById('rj-modelo-info'); if (m) m.innerHTML = _rjModelo ? `Modelo guardado: <b>${cadEsc(_rjModelo.nome)}</b>` : '<span style="color:#b45309">Nenhum modelo carregado — escolha o .docx da proposta.</span>';
}
async function ancRjModeloRemover() {
  const msg = document.getElementById('rj-prop-msg');
  if (!_rjModelo || !confirm(`Remover o modelo "${_rjModelo.nome}" guardado?`)) return;
  try { await rjApagar(rjChaveModelo()); _rjModelo = null; msg.style.color = '#15803d'; msg.textContent = '✔ Modelo removido.'; } catch (e) { msg.style.color = '#b91c1c'; msg.textContent = 'Erro: ' + e.message; }
  rjMostrarDicaProposta();
}
async function ancRjModeloArquivo(input) {
  const msg = document.getElementById('rj-prop-msg'), f = input.files && input.files[0]; if (!f) return;
  try {
    if (!window.JSZip) await mfCarregarScript(RJ_JSZIP);
    const buf = await f.arrayBuffer(), zip = await JSZip.loadAsync(buf);
    const xml = zip.file('word/document.xml'); if (!xml) throw new Error('não é um arquivo Word (.docx)');
    if (!/TABELA DE FRETES/i.test(await xml.async('string'))) throw new Error('o modelo não tem a "TABELA DE FRETES" (ECONOMICO / EXPRESSO)');
    _rjModelo = { nome: f.name, b64: rjB64(buf), em: new Date().toISOString() };
    const onde = await rjGravar(rjChaveModelo(), _rjModelo);
    msg.style.color = '#15803d'; msg.textContent = `✔ Modelo guardado ${onde === 'banco' ? 'no banco' : 'neste navegador'}.`;
  } catch (e) { msg.style.color = '#b91c1c'; msg.textContent = 'Erro no modelo: ' + e.message; }
  input.value = ''; rjMostrarDicaProposta();
}
// monta o .docx da proposta com a TABELA REAJUSTADA do cliente (zonas agrupadas por tarifa)
async function rjMontarProposta(tab, nova, cli) {
  if (!window.JSZip) await mfCarregarScript(RJ_JSZIP);
  const zip = await JSZip.loadAsync(rjB64Buf(_rjModelo.b64));
  const doc = new DOMParser().parseFromString(await zip.file('word/document.xml').async('string'), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('o modelo não pôde ser lido');
  const els = (n, tag) => [...n.getElementsByTagNameNS(RJ_W, tag)], filhos = (n, tag) => [...n.childNodes].filter(x => x.localName === tag);
  const txt = n => els(n, 't').map(x => x.textContent).join('');
  const fmt = (v, d = 2) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const mk = (tag, attrs) => { const e = doc.createElementNS(RJ_W, 'w:' + tag); Object.entries(attrs || {}).forEach(([k, v]) => e.setAttributeNS(RJ_W, 'w:' + k, v)); return e; };
  const escreve = (cel, valor, sz) => {
    let p = filhos(cel, 'p')[0]; if (!p) { p = mk('p'); cel.appendChild(p); }
    let ts = els(p, 't');
    if (!ts.length) { const r = mk('r'), rp = mk('rPr'); rp.appendChild(mk('sz', { val: String(sz || 14) })); r.appendChild(rp); const tt = mk('t'); r.appendChild(tt); p.appendChild(r); ts = [tt]; }
    ts[0].textContent = valor; ts.slice(1).forEach(x => { x.textContent = ''; });
    if (sz) els(p, 'r').forEach(r => { let rp = filhos(r, 'rPr')[0]; if (!rp) { rp = mk('rPr'); r.insertBefore(rp, r.firstChild); } let s = filhos(rp, 'sz')[0]; if (!s) { s = mk('sz'); rp.appendChild(s); } s.setAttributeNS(RJ_W, 'w:val', String(sz)); });
  };
  const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const semIds = n => { [n, ...n.getElementsByTagName('*')].forEach(e => { e.removeAttributeNS(W14, 'paraId'); e.removeAttributeNS(W14, 'textId'); }); return n; };
  const tbls = els(doc, 'tbl');
  // cabeçalho do cliente: "Cliente:" e "CNPJ:" do lado direito (a partir da 4ª célula)
  tbls.forEach(tbl => filhos(tbl, 'tr').forEach(tr => {
    const cs = filhos(tr, 'tc');
    cs.forEach((c, i) => { if (i < 3 || !cs[i + 1]) return; const l = txt(c).trim();
      if (l === 'Cliente:' && cli.nome) escreve(cs[i + 1], cli.nome);
      if (l === 'CNPJ:' && cli.cnpj) escreve(cs[i + 1], cli.cnpj); });
  }));
  // tabela de fretes: a do ECONOMICO vira a tabela de zonas; a do EXPRESSO (título + tabela) sai
  const idx = tbls.findIndex(tb => { const l = filhos(tb, 'tr'); return l.length > 1 && /^ECONOM/i.test(txt(filhos(l[1], 'tc')[0] || tb).trim()); });
  if (idx < 1) throw new Error('o modelo não tem a tabela de fretes (ECONOMICO)');
  const tab1 = tbls[idx], tit1 = tbls[idx - 1];
  const idx2 = tbls.findIndex(tb => { const l = filhos(tb, 'tr'); return l.length > 1 && /^EXPRES/i.test(txt(filhos(l[1], 'tc')[0] || tb).trim()); });
  if (idx2 > 0) { tbls[idx2 - 1].remove(); tbls[idx2].remove(); }
  els(tit1, 't').forEach((x, i) => { x.textContent = i === 0 ? `  TABELA DE FRETES — ${cli.nome || tab.nome} (Origem: ITAJAI/SC) — valores por zona` : ''; });
  const grupos = rjGrupos(tab, nova), linhas = filhos(tab1, 'tr'), hdr = linhas[0], p1 = linhas[1], p2 = linhas[2] || linhas[1];
  linhas.forEach(r => r.remove());
  const grid = filhos(tab1, 'tblGrid')[0], total = filhos(grid, 'gridCol').reduce((s, g) => s + (+g.getAttributeNS(RJ_W, 'w') || 0), 0) || 10000;
  const larg = [0.46, 0.13, 0.15, 0.12, 0.14].map(f => Math.round(total * f));
  filhos(grid, 'gridCol').forEach(g => g.remove());
  larg.forEach(w => grid.appendChild(mk('gridCol', { w: String(w) })));
  const linha = (proto, vals, esq) => {
    const tr = semIds(proto.cloneNode(true)), cs = filhos(tr, 'tc'), modelo = [cs[2], cs[3]];
    cs.forEach(c => c.remove());
    vals.forEach((v, i) => {
      const c = semIds((esq && i === 0 ? modelo[0] : modelo[1]).cloneNode(true)), tcw = els(c, 'tcW')[0];
      tcw.setAttributeNS(RJ_W, 'w:w', String(larg[i]));
      const gs = els(c, 'gridSpan')[0]; if (gs) gs.remove();
      escreve(c, v, 16);
      const jc = els(c, 'jc')[0]; if (jc) jc.setAttributeNS(RJ_W, 'w:val', i === 0 ? 'left' : 'right');
      tr.appendChild(c);
    });
    return tr;
  };
  const hc = filhos(hdr, 'tc'), hProto = hc[3] || hc[0];
  const hr = semIds(hdr.cloneNode(true)); filhos(hr, 'tc').forEach(c => c.remove());
  ['ZONA(S)', `MÍNIMO até ${tab.franquia} kg (R$)`, `EXCEDENTE acima de ${tab.franquia} kg (R$/kg)`, 'ADVALOREM (% s/ NF)', `PEDÁGIO (R$/${tab.fracao} kg)`].forEach((v, i) => {
    const c = semIds(hProto.cloneNode(true)); els(c, 'tcW')[0].setAttributeNS(RJ_W, 'w:w', String(larg[i])); const gs = els(c, 'gridSpan')[0]; if (gs) gs.remove();
    escreve(c, v, 14); hr.appendChild(c);
  });
  tab1.appendChild(hr);
  grupos.forEach((g, i) => tab1.appendChild(linha(i % 2 ? p2 : p1, [g.itens.map(i => i.nome + (i.tde ? ` (TDE R$ ${fmt(i.tde)})` : '')).join(' · '), fmt(g.n.minimo), fmt(g.n.exc), fmt(g.n.adv * 100, 3) + '%', fmt(g.n.ped)], true)));
  // item 14 das generalidades (logo abaixo do 13): CBS e IBS
  const c13 = els(doc, 'tc').find(c => txt(c).trim() === '13.');
  if (c13) {
    const tr13 = c13.parentNode, prox = tr13.nextSibling && [...(function* () { let n = tr13.nextSibling; while (n) { if (n.localName === 'tr') { yield n; return; } n = n.nextSibling; } })()][0];
    const cs13 = filhos(tr13, 'tc'), csP = prox ? filhos(prox, 'tc') : [], i13 = cs13.indexOf(c13);
    if (csP[i13] && csP[i13 + 1]) {
      const poe = (alvo, modelo, valor) => { const p = semIds(filhos(modelo, 'p')[0].cloneNode(true)); filhos(alvo, 'p').forEach(x => x.remove()); alvo.appendChild(p); const ts = els(p, 't'); ts[0].textContent = valor; ts.slice(1).forEach(x => { x.textContent = ''; }); };
      poe(csP[i13], c13, '14.');
      poe(csP[i13 + 1], cs13[i13 + 1], 'CBS e IBS (Reforma Tributaria): os valores desta proposta nao incluem a CBS (Contribuicao sobre Bens e Servicos) e o IBS (Imposto sobre Bens e Servicos). Esses tributos serao acrescidos ao valor do frete e destacados no documento fiscal, conforme a legislacao vigente a epoca da prestacao do servico (EC 132/2023 e LC 214/2025), observadas as aliquotas e regras do periodo de transicao.');
    }
  }
  // pedágio das generalidades acompanha a tabela (quando é o mesmo valor em todas as zonas)
  const peds = [...new Set(grupos.map(g => g.n.ped))];
  if (peds.length === 1) els(doc, 't').filter(x => /^R\$\s*[\d.]+,\d+\s+por fra/.test(x.textContent.trim())).forEach(x => { x.textContent = x.textContent.replace(/R\$\s*[\d.]+,\d+/, 'R$ ' + fmt(peds[0])).replace(/fracao de \d+ kg/, `fracao de ${tab.fracao} kg`); });
  if (cli.validade) els(doc, 't').filter(x => /^Validade:/.test(x.textContent.trim())).forEach(x => { x.textContent = 'Validade: ate ' + cli.validade; });
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + new XMLSerializer().serializeToString(doc).replace(/^<\?xml[^>]*\?>\s*/, ''));
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
  return { blob, grupos: grupos.length, zonas: tab.zonas.length };
}
async function ancRjGerarProposta() {
  const msg = document.getElementById('rj-prop-msg'), q = id => document.getElementById(id);
  const erro = s => { msg.style.color = '#b91c1c'; msg.textContent = s; };
  if (!_rjModelo) return erro('Carregue primeiro o modelo da proposta (.docx).');
  const tab = rjTab(); if (!tab) return erro('Importe ou abra a tabela do cliente (Análise de Tabela) para gerar a proposta.');
  const d = q('rj-p-val').value, validade = d ? d.split('-').reverse().join('/') : '';
  let cnpj = q('rj-p-cnpj').value.trim(); const dig = cnpj.replace(/\D/g, ''); if (dig.length === 14) cnpj = dig.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  const cli = { nome: q('rj-p-cli').value.trim(), cnpj, validade };
  try {
    msg.style.color = '#64748b'; msg.textContent = 'Gerando a proposta...';
    const r = await rjMontarProposta(tab, rjNovaTabela(tab), cli);
    const nome = 'Proposta_Comercial_' + (cli.nome || tab.nome || 'cliente').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') + '_' + new Date().toISOString().slice(0, 10) + '.docx';
    const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = nome; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    msg.style.color = '#15803d'; msg.textContent = `✔ Proposta gerada (${nome}) com a tabela reajustada: ${r.zonas} zonas em ${r.grupos} linhas (zonas com a mesma tarifa juntas).`;
  } catch (e) { erro('Erro ao gerar a proposta: ' + e.message); }
}
