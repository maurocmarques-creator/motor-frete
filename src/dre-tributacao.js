// dre-tributacao.js — DRE com a NOVA TRIBUTAÇÃO (IBS/CBS), CT-e a CT-e, lado a lado:
//   Hoje (ICMS + impostos)  |  Nova tributação com a tabela ATUAL  |  Nova tributação com a tabela REAJUSTADA
// Fonte dos dados: o que estiver na Análise de custo (tela 147 + filtros + minutas desmarcadas) e a tabela/reajuste
// da aba Reajuste. Esta tela só LÊ esses dados: não altera nada nas outras telas.
// A conta do DRE segue a do painel de viabilidade do projeto (faturamento -> CPP/ICMS/CBS/IBS -> receita líquida ->
// custos -> resultado antes do IRPJ+CSLL -> resultado final), com a auditoria campo a campo ao clicar na linha.
//
// Regras da nova tributação aplicadas (parâmetros editáveis; confirmar com a assessoria tributária):
//  - CBS e IBS "por fora": calculados sobre o valor do serviço e somados ao faturamento (não saem do preço do serviço).
//  - ICMS "por dentro", com a alíquota do próprio CT-e, na parcela que ainda existe no ano (100% até 2028; cai 10 pontos ao ano de 2029 a 2032; extinto em 2033).
//  - PIS/COFINS deixam de existir a partir de 2027 (a CBS os substitui).
//  - Não cumulatividade: créditos de IBS/CBS sobre os custos de terceiros (coleta, entrega, transferência) entram como
//    redução do tributo a pagar, na parcela dos custos que gera crédito (padrão 0%: conservador).
//  - IRPJ+CSLL só incide sobre resultado positivo.

const DT_REF = { cbs: 10.4, ibs: 17.7 };   // alíquotas de referência ESTIMADAS (a definição final é do Senado)
const DT_PRESETS = {
  atual: { rot: 'Hoje (ICMS + PIS/COFINS, sem IBS/CBS)', cbs: 0, ibs: 0, icmsRest: 100 },
  a2027: { rot: '2027–2028: CBS + IBS 0,1% (PIS/COFINS extintos)', cbs: DT_REF.cbs, ibs: 0.1, icmsRest: 100 },
  a2029: { rot: '2029: IBS 10% da alíquota · ICMS 90%', cbs: DT_REF.cbs, ibs: DT_REF.ibs * 0.1, icmsRest: 90 },
  a2030: { rot: '2030: IBS 20% · ICMS 80%', cbs: DT_REF.cbs, ibs: DT_REF.ibs * 0.2, icmsRest: 80 },
  a2031: { rot: '2031: IBS 30% · ICMS 70%', cbs: DT_REF.cbs, ibs: DT_REF.ibs * 0.3, icmsRest: 70 },
  a2032: { rot: '2032: IBS 40% · ICMS 60%', cbs: DT_REF.cbs, ibs: DT_REF.ibs * 0.4, icmsRest: 60 },
  a2033: { rot: '2033: regime pleno (IBS 100%, sem ICMS)', cbs: DT_REF.cbs, ibs: DT_REF.ibs, icmsRest: 0 },
};
const DT_DEF = { preset: 'a2027', cbs: DT_PRESETS.a2027.cbs, ibs: DT_PRESETS.a2027.ibs, red: 0, modo: 1, icmsRest: 100, icmsInc: 0, imp: 15, impH: 26, cpp: 0.9, ir: 34, irH: 0, cred: 10.5 };
let _dtP = { ...DT_DEF };
let _dtIniciou = false;
let _dtLinhas = [];     // linhas calculadas { c, F0, F1, h, a, b }
let _dtPg = 0;
const DT_PG = 100;

function dtChave() { return 'mf_dre_trib6_' + ((MF.cfg && MF.cfg.projeto) || 'motor'); }
function dtSalvar() { try { localStorage.setItem(dtChave(), JSON.stringify(_dtP)); } catch (e) { /* sem armazenamento */ } }
function dtNum(id, pad) { const el = document.getElementById(id); const v = el ? freteNum(el.value) : null; return v === null ? pad : v; }

// ---------- cálculo (um CT-e, um cenário) ----------
// F = frete cobrado (com ICMS por dentro), como na tela 147. Q = parâmetros da tributação.
function dtCalc(c, F, Q) {
  const fr = c.frete, a = fr ? c.icms / fr : 0, ti = fr ? c.imposto / fr : 0, tc = fr ? c.comis / fr : 0;
  const k = c.custos, coleta = k.coleta, entrega = k.entrega, transf = k.transf, seguro = k.seguro;
  const outros = k.outros + k.difal + k.desp;                                 // colunas OUTROS + DIFAL + C.DESPACHO da tela 147
  const fixo = coleta + entrega + transf + seguro + outros;                  // custos operacionais do CT-e, direto das colunas da 147 (sem impostos)
  const rc = Q.cbs * (1 - Q.red / 100) / 100, ri = Q.ibs * (1 - Q.red / 100) / 100;
  const aI = a * Q.icmsRest / 100;                                            // ICMS que ainda existe no ano
  // modo 1 = mantém o frete final de hoje (o valor do serviço encolhe para caber os tributos); modo 0 = soma IBS/CBS por fora (cliente paga mais)
  const B = Q.modo ? (Q.icmsInc ? F * (1 - aI) / (1 + rc + ri) : F / (1 / (1 - aI) + rc + ri)) : F * (1 - a);   // valor do serviço, sem tributos
  const cbs = B * rc, ibs = B * ri;                                           // por fora do valor do serviço
  let fat, icms, bc;
  if (Q.icmsInc) { fat = (B + cbs + ibs) / (1 - aI); icms = fat * aI; bc = fat; }   // IBS/CBS integram a base do ICMS
  else { bc = B / (1 - aI); icms = bc * aI; fat = bc + cbs + ibs; }
  const pcv = fat * Q.imp / 100;                                              // impostos: % informado na tela × faturamento total (cada coluna usa o seu)
  const cpp = fat * Q.cpp / 100;
  const tb = entrega + transf;                                                // base do crédito
  const cred = tb * Q.cred / 100;                             // crédito de IBS+CBS: (custo de transferência + custo de entrega) × alíquota de crédito
  const ded = icms + cbs + ibs + pcv + cpp;
  const rl = fat - ded + cred;                                                // receita líquida
  const comRaw = tc * (fat - cbs - ibs);                                      // comissão: mesma base do frete de hoje
  const com = (rl - fixo) > 0 ? comRaw : 0;                                   // só é paga se o resultado antes da comissão for positivo
  const custos = fixo + com;
  const pre = rl - custos;
  const ir = pre > 0 ? pre * Q.ir / 100 : 0;
  return { F, a, ti, tc, B, rc, ri, cbs, ibs, aI, bc, fat, icms, pcv, cpp, ded, cred, tb, rl, coleta, entrega, transf, seguro, outros, fixo, com, custos, pre, ir, fin: pre - ir };
}
const DT_CAMPOS = ['F', 'B', 'bc', 'tb', 'cbs', 'ibs', 'icms', 'fat', 'pcv', 'cpp', 'ded', 'cred', 'rl', 'coleta', 'entrega', 'transf', 'seguro', 'outros', 'fixo', 'com', 'custos', 'pre', 'ir', 'fin'];
const dtQHoje = () => ({ ..._dtP, cbs: 0, ibs: 0, red: 0, modo: 0, icmsRest: 100, imp: _dtP.impH, ir: _dtP.irH, cred: 0 });

// ---------- dados ----------
function dtPassa(c) {
  const q = id => document.getElementById(id);
  const mes = q('anc-f-mes') ? q('anc-f-mes').value : '', tirar = q('anc-f-excl') ? q('anc-f-excl').checked : false;
  if (mes && c.data.slice(0, 7) !== mes) return false;
  if (tirar && c.excl) return false;
  if (!q('dt-fm').checked && _ancFMin.has(c.minuta)) return false;
  const g = q('dt-serv').value; if (g && rjGrupo(c) !== g) return false;
  if (_ancDesm.has(c.minuta)) return false;
  return ['servico', 'cliente', 'base', 'trecho'].every(k => !_ancSel[k].size || ancValores(c, k).some(x => _ancSel[k].has(x)));
}
function dtCalcular() {
  const Q = _dtP, Qh = dtQHoje(), t = rjTab();
  let nova = null;
  if (t && _ancLinhas.length) { rjPreparar(); nova = rjNovaTabela(t); }
  const alvo = _ancLinhas.filter(c => c.frete > 0 && dtPassa(c));
  _dtLinhas = alvo.map(c => {
    const F1 = nova ? rjAvalia(c, nova).F1 : c.frete;
    return { c, F0: c.frete, F1, h: dtCalc(c, c.frete, Qh), a: dtCalc(c, c.frete, Q), b: dtCalc(c, F1, Q) };
  });
  return { nova, t, semFrete: _ancLinhas.filter(c => !(c.frete > 0) && dtPassa(c)).length };
}
function dtSomar(k) {
  const s = {}; DT_CAMPOS.forEach(f => { s[f] = 0; }); _dtLinhas.forEach(x => DT_CAMPOS.forEach(f => { s[f] += x[k][f]; }));
  s.ir = s.pre > 0 ? s.pre * (k === 'h' ? _dtP.irH : _dtP.ir) / 100 : 0; s.fin = s.pre - s.ir;   // no conjunto, IRPJ+CSLL incide sobre o resultado total: se for negativo, é zero
  return s;
}

// ---------- linhas do DRE (iguais no resumo e na auditoria) ----------
function dtDreLinhas(Q) {
  const pc = n => ancFmt(n, 2) + '%';
  const rc = Q.cbs * (1 - Q.red / 100), ri = Q.ibs * (1 - Q.red / 100);
  return [
    { sec: 'Receita — a coluna % mostra a alíquota de cada tributo (CBS e IBS sobre o serviço; ICMS sobre a base do ICMS)' },
    { campo: 'Frete cobrado (tela 147, com ICMS por dentro)', f: 'valor total do CT-e', k: 'F', semPct: false },
    { campo: 'Valor do serviço (sem tributos)', f: Q.modo ? 'mantém o frete de hoje: o serviço encolhe para caber CBS, IBS e ICMS' : 'frete × (1 − alíquota de ICMS do CT-e)', k: 'B', semPct: true },
    { campo: 'CBS (por fora)', f: `valor do serviço × ${pc(rc)}`, k: 'cbs', taxa: ['cbs', 'B'] },
    { campo: 'IBS (por fora)', f: `valor do serviço × ${pc(ri)}`, k: 'ibs', taxa: ['ibs', 'B'] },
    { campo: 'ICMS (por dentro)', f: Q.icmsInc ? `(serviço + CBS + IBS) ÷ (1 − ICMS) × ICMS · ICMS do CT-e × ${ancFmt(Q.icmsRest, 0)}% que resta` : `base do ICMS (serviço ÷ (1 − ICMS), sem CBS/IBS) × ICMS · ICMS do CT-e × ${ancFmt(Q.icmsRest, 0)}% que resta`, k: 'icms', taxa: ['icms', 'bc'] },
    { campo: 'FATURAMENTO TOTAL', f: Q.icmsInc ? '(serviço + CBS + IBS) ÷ (1 − ICMS)' : 'base do ICMS (serviço ÷ (1 − ICMS)) + CBS + IBS por fora', k: 'fat', fin: true },
    { sec: 'Deduções da receita — a coluna % mostra a alíquota de cada tributo (só o total é % do faturamento)' },
    { campo: '(−) ICMS', f: 'alíquota sobre a base do ICMS', k: 'icms', neg: true, taxa: ['icms', 'bc'] },
    { campo: '(−) CBS', f: 'alíquota sobre o valor do serviço', k: 'cbs', neg: true, taxa: ['cbs', 'B'] },
    { campo: '(−) IBS', f: 'alíquota sobre o valor do serviço', k: 'ibs', neg: true, taxa: ['ibs', 'B'] },
    { campo: '(−) Impostos (% informado)', f: 'faturamento total × % de impostos informado na tela (Hoje e Nova tributação têm o seu)', k: 'pcv', neg: true },
    { campo: '(−) CPP', f: `faturamento × ${pc(Q.cpp)}`, k: 'cpp', neg: true },
    { campo: '= Total de deduções', f: '', k: 'ded', neg: true, fin: true },
    { campo: '(+) Créditos de IBS/CBS', f: `(custo de transferência + custo de entrega) × ${ancFmt(Q.cred, 2)}% (IBS e CBS)`, k: 'cred', taxa: ['cred', 'tb'] },
    { campo: '= RECEITA LÍQUIDA', f: 'faturamento − deduções + créditos', k: 'rl', fin: true },
    { sec: 'Custos operacionais (do CT-e na tela 147, sem tributos) — % sobre o faturamento total' },
    { campo: '(−) Coleta', f: '', k: 'coleta', neg: true },
    { campo: '(−) Entrega', f: '', k: 'entrega', neg: true },
    { campo: '(−) Transferência', f: '', k: 'transf', neg: true },
    { campo: '(−) Seguro (custo)', f: '', k: 'seguro', neg: true },
    { campo: '(−) Outros (difal, despacho e ajustes)', f: 'colunas OUTROS + DIFAL + C.DESPACHO da tela 147', k: 'outros', neg: true },
    { campo: '(−) Comissão', f: 'alíquota de comissão do CT-e × frete (sem IBS/CBS); resultado antes da comissão negativo = comissão zero', k: 'com', neg: true },
    { campo: '= Total de custos', f: '', k: 'custos', neg: true, fin: true },
    { sec: 'Resultado — % sobre o faturamento total' },
    { campo: '= RESULTADO ANTES DO IRPJ+CSLL', f: 'receita líquida − custos', k: 'pre', fin: true },
    { campo: '(−) IRPJ + CSLL', f: `só se o resultado antes for positivo: × ${ancFmt(Q.ir, 1)}% na Nova tributação (Hoje: ${ancFmt(Q.irH, 1)}%, pois o imposto de hoje já inclui o IR); negativo = zero; no conjunto, sobre o resultado total`, k: 'ir', neg: true },
    { campo: '= RESULTADO FINAL', f: 'resultado antes − IRPJ+CSLL', k: 'fin', fin: true },
    { campo: 'Margem s/ faturamento total', f: 'resultado final ÷ faturamento total', razao: ['fin', 'fat'], fin: true },
    { campo: 'Margem s/ receita líquida', f: 'resultado final ÷ receita líquida', razao: ['fin', 'rl'] },
  ];
}
// tabela de DRE com 3 cenários (valores r0/r1/r2 = objetos com DT_CAMPOS)
function dtTabelaDre(rs, Q, cls) {
  const R = 'text-align:right', th = rot => `<th style="${R}">${rot}</th><th style="${R}">%</th>`;
  const val = (x, k) => x[k], fmtV = v => (v < 0 ? '−' : '') + ancFmt(Math.abs(v), 2);
  let h = `<table class="anc-compacta ${cls || ''}"><thead><tr><th>Campo</th><th>Fórmula</th><th colspan="2" style="${R};border-left:1px solid #fff">Hoje (ICMS + impostos)</th><th colspan="2" style="${R};border-left:1px solid #fff">Nova tributação · com reajuste</th></tr></thead><tbody>`;
  dtDreLinhas(Q).forEach(l => {
    if (l.sec) { h += `<tr><td colspan="6" style="background:#eaf0fb;color:#1e3a8a;font-weight:700;text-transform:uppercase;font-size:.72rem;letter-spacing:.4px">${l.sec}</td></tr>`; return; }
    const cel = (r, i) => {
      let t, p = '';
      if (l.razao) { t = r[l.razao[1]] ? ancFmt(r[l.razao[0]] / r[l.razao[1]] * 100, 2) + '%' : '—'; }
      else { const v = (l.neg ? -1 : 1) * val(r, l.k); t = fmtV(v); p = l.semPct ? '' : l.taxa ? (r[l.taxa[1]] ? ancFmt(r[l.taxa[0]] / r[l.taxa[1]] * 100, 2) + '%' : '') : r.fat ? ancFmt(val(r, l.k) / r.fat * 100, 2) + '%' : ''; if (l.neg && l.k !== 'icms' && v === 0) t = '0,00'; }
      const cor = (!l.razao && l.fin && /RESULTADO|ANTES/.test(l.campo)) ? `color:${(l.neg ? -1 : 1) * val(r, l.k) >= 0 ? '#15803d' : '#dc2626'};` : (l.razao ? `color:${r.fin >= 0 ? '#15803d' : '#dc2626'};` : '');
      return `<td style="${R};${cor}${i ? 'border-left:1px solid #e2e8f0;' : 'border-left:1px solid #e2e8f0;'}${l.fin ? 'font-weight:700' : ''}">${t}</td><td style="${R};color:#64748b;font-size:.72rem">${p}</td>`;
    };
    h += `<tr${l.fin ? ' style="background:#f8fafc"' : ''}><td${l.fin ? ' style="font-weight:700"' : ''}>${l.campo}</td><td style="white-space:normal;color:#64748b;font-size:.72rem">${l.f || ''}</td>${rs.map(cel).join('')}</tr>`;
  });
  return h + '</tbody></table>';
}

// ---------- tela ----------
function dtLerCampos() {
  _dtP.preset = document.getElementById('dt-preset').value;
  _dtP.cbs = dtNum('dt-cbs', 0); _dtP.ibs = dtNum('dt-ibs', 0); _dtP.red = dtNum('dt-red', 0);
  _dtP.icmsRest = dtNum('dt-icms', 100); _dtP.modo = +document.getElementById('dt-modo').value; _dtP.icmsInc = +document.getElementById('dt-inc').value;
  _dtP.imp = dtNum('dt-imp', 15); _dtP.impH = dtNum('dt-imph', 26); _dtP.cpp = dtNum('dt-cpp', 0); _dtP.ir = dtNum('dt-ir', 34); _dtP.irH = dtNum('dt-irh', 0); _dtP.cred = dtNum('dt-cred', 0);
}
function dtPreencherCampos() {
  const q = id => document.getElementById(id), f = v => String(v).replace('.', ',');
  q('dt-preset').value = DT_PRESETS[_dtP.preset] ? _dtP.preset : 'personalizado';
  q('dt-cbs').value = f(+(+_dtP.cbs).toFixed(3)); q('dt-ibs').value = f(+(+_dtP.ibs).toFixed(3)); q('dt-red').value = f(_dtP.red);
  q('dt-icms').value = f(_dtP.icmsRest); q('dt-modo').value = _dtP.modo; q('dt-inc').value = _dtP.icmsInc; q('dt-imp').value = f(_dtP.imp); q('dt-imph').value = f(_dtP.impH);
  q('dt-cpp').value = f(_dtP.cpp); q('dt-ir').value = f(_dtP.ir); q('dt-irh').value = f(_dtP.irH); q('dt-cred').value = f(_dtP.cred);
}
function carregarDreTrib() {
  if (!_dtIniciou) {
    _dtIniciou = true;
    try { const s = localStorage.getItem(dtChave()); if (s) _dtP = { ...DT_DEF, ...JSON.parse(s) }; } catch (e) { /* padrão */ }
    document.getElementById('dt-preset').innerHTML = Object.entries(DT_PRESETS).map(([k, v]) => `<option value="${k}">${v.rot}</option>`).join('') + '<option value="personalizado">Personalizado</option>';
    dtPreencherCampos();
  }
  dtRender();
}
function ancDtPreset(id) {
  const p = DT_PRESETS[id];
  // o cenário muda só o que depende do ano (IBS e ICMS que resta); CBS, CPP, IRPJ+CSLL e demais campos ficam como o usuário gravou
  if (p) { Object.assign(_dtP, { preset: id, ibs: p.ibs, icmsRest: p.icmsRest }); dtPreencherCampos(); dtSalvar(); dtRender(); }
}
function ancDtMudou() {
  dtLerCampos();
  const bate = Object.entries(DT_PRESETS).find(([, p]) => Math.abs(p.ibs - _dtP.ibs) < 1e-9 && p.icmsRest === _dtP.icmsRest);
  _dtP.preset = bate ? bate[0] : 'personalizado'; document.getElementById('dt-preset').value = _dtP.preset;
  dtSalvar(); dtRender();
}
function ancDtPg(d) { _dtPg = Math.max(0, _dtPg + d); dtRenderLista(); }
function ancDtOrd() { _dtPg = 0; dtRenderLista(); }

function dtRender() {
  const box = document.getElementById('dt-res'); if (!box) return;
  if (!_ancLinhas.length) {
    box.innerHTML = '<div class="table-card" style="font-size:.86rem;color:#64748b">Não há dados ainda. Importe a <b>tela 147</b> na aba <b>📊 Análise de custo</b> (ou abra uma análise salva pelo menu <b>📂 Análise de Tabela</b>) e volte aqui. Para ver o cenário <b>com reajuste</b>, importe também a tabela do cliente na aba Reajuste de tabela.</div>';
    return;
  }
  const { nova, t, semFrete } = dtCalcular();
  const Q = _dtP, n = _dtLinhas.length;
  if (!n) { box.innerHTML = '<div class="table-card" style="font-size:.86rem;color:#64748b">Nenhum CT-e com os filtros atuais (os filtros de mês, cliente, base e trecho são os da Análise de custo).</div>'; return; }
  const H = dtSomar('h'), A = dtSomar('a'), B = dtSomar('b');
  const mg = (x, k) => x.fat ? x[k] / x.fat : 0, R = 'text-align:right';
  const dif = (v, ref) => { const d = v - ref; return `<span style="color:${d >= 0 ? '#15803d' : '#dc2626'};font-weight:700">${d >= 0 ? '+' : '−'}${ancFmt(Math.abs(d), 0)}</span>`; };
  const card = (tit, x, ref, cor) => `<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 14px;min-width:0"><div style="font-size:.72rem;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.3px">${tit}</div><div style="font-size:1.6rem;font-weight:800;color:${cor};margin:2px 0">${ancFmt(x.pre, 0)}</div><div style="font-size:.74rem;color:#475569">margem ${ancFmt(mg(x, 'pre') * 100, 2)}% do faturamento${ref ? '<br>' : ''}${ref ? dif(x.pre, ref.pre) + ' vs ' + ref.nome : ''}</div></div>`;
  const aviso = !t ? '<div style="background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:8px 12px;font-size:.8rem;color:#9a3412;margin-bottom:10px">Nenhuma tabela do cliente carregada: o cenário <b>com reajuste</b> sai igual ao da tabela atual. Importe a tabela na aba <b>Reajuste de tabela</b> (ou abra uma análise salva) e informe o reajuste.</div>' : '';
  const nMod = _dtLinhas.filter(x => Math.abs(x.F1 - x.F0) > 0.004).length;
  let h = aviso + `<div style="font-size:.8rem;color:#475569;margin-bottom:8px"><b>${n}</b> CT-e no cálculo${semFrete ? ` (${semFrete} sem valor de frete ficaram de fora)` : ''} · ${t ? `reajuste aplicado em <b>${nMod}</b> CT-e (os que conferem com a tabela “${cadEsc(t.nome)}”)` : 'sem reajuste'} · filtros de mês, cliente, base, trecho e minutas desmarcadas: os da Análise de custo.</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:12px">${card('Hoje — resultado antes do IRPJ+CSLL', H, null, '#1e293b')}${card('Nova tributação · com reajuste', B, { pre: H.pre, nome: 'hoje' }, B.pre >= 0 ? '#15803d' : '#dc2626')}</div>`;
  h += `<div class="table-card" style="margin-bottom:12px;overflow-x:auto"><h3 style="margin-bottom:8px">DRE do conjunto filtrado (${n} CT-e)</h3>${dtTabelaDre([H, B], Q)}
    <div style="font-size:.72rem;color:#64748b;margin-top:6px">“Hoje” = ICMS + impostos pelo % informado, sem IBS/CBS. Na coluna da nova tributação valem os parâmetros acima. O reajuste só altera o frete dos CT-e que conferem com a tabela do cliente.</div></div>`;
  h += `<div class="table-card" style="overflow-x:auto"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px"><h3 style="margin:0">Linha a linha — clique no CT-e para abrir o DRE</h3>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:.78rem"><label>Ordenar <select id="dt-ord" onchange="ancDtOrd()"><option value="resAsc">Pior resultado (com reajuste)</option><option value="resDesc">Melhor resultado (com reajuste)</option><option value="efeito">Maior perda pela nova tributação e reajuste</option><option value="fat">Maior faturamento</option></select></label>
    <button class="cad-btn" type="button" style="background:var(--green);padding:5px 10px;font-size:.76rem" onclick="ancDtCsv()">📥 Exportar CSV</button></div></div>
    <div id="dt-pager" style="display:flex;gap:10px;align-items:center;margin-bottom:6px;font-size:.78rem"></div><div id="dt-lista"></div></div>`;
  box.innerHTML = h;
  _dtPg = 0; dtRenderLista();
}
function dtOrdenar() {
  const o = (document.getElementById('dt-ord') || {}).value || 'resAsc';
  const k = { resAsc: x => x.b.pre, resDesc: x => -x.b.pre, efeito: x => x.b.pre - x.h.pre, fat: x => -x.b.fat }[o];
  return _dtLinhas.slice().sort((x, y) => k(x) - k(y));
}
function dtRenderLista() {
  const el = document.getElementById('dt-lista'); if (!el) return;
  const ord = dtOrdenar(), pgs = Math.max(1, Math.ceil(ord.length / DT_PG)); _dtPg = Math.min(_dtPg, pgs - 1);
  const ini = _dtPg * DT_PG, fatia = ord.slice(ini, ini + DT_PG), R = 'text-align:right', m = (v, f) => f ? ancFmt(v / f * 100, 1) + '%' : '—';
  const cor = v => v < 0 ? 'color:#dc2626;' : '';
  window._dtVis = fatia;
  document.getElementById('dt-pager').innerHTML = `<button class="cad-btn" type="button" style="padding:4px 10px" onclick="ancDtPg(-1)" ${_dtPg ? '' : 'disabled'}>‹</button><span>Página ${_dtPg + 1} de ${pgs} · ${ord.length} CT-e</span><button class="cad-btn" type="button" style="padding:4px 10px" onclick="ancDtPg(1)" ${_dtPg < pgs - 1 ? '' : 'disabled'}>›</button>`;
  el.innerHTML = `<table class="anc-compacta"><thead><tr><th>Minuta</th><th>Data</th><th>Cliente</th><th>Serviço</th><th>Destino</th><th style="${R}">Peso</th><th style="${R}">Frete hoje</th><th style="${R}">Frete c/ reajuste</th><th style="${R}">Result. hoje</th><th style="${R}">Result. c/ reajuste</th><th style="${R}">Margem hoje</th><th style="${R}">Margem c/ reajuste</th></tr></thead><tbody>` +
    fatia.map((x, i) => { const c = x.c; return `<tr class="dt-lin" style="cursor:pointer" onclick="ancDtLinha(this,${i})"><td>${cadEsc(c.minuta)}</td><td>${cadEsc(c.data)}</td><td style="max-width:180px;overflow:hidden;text-overflow:ellipsis">${cadEsc(c.cliente)}</td><td>${cadEsc(c.servico)}</td><td>${cadEsc(c.destino)}</td><td style="${R}">${ancFmt(c.peso, 1)}</td><td style="${R}">${ancFmt(x.F0, 2)}</td><td style="${R}">${ancFmt(x.F1, 2)}</td><td style="${R};${cor(x.h.pre)}">${ancFmt(x.h.pre, 2)}</td><td style="${R};${cor(x.b.pre)}">${ancFmt(x.b.pre, 2)}</td><td style="${R};${cor(x.h.pre)}">${m(x.h.pre, x.h.fat)}</td><td style="${R};${cor(x.b.pre)}">${m(x.b.pre, x.b.fat)}</td></tr>`; }).join('') + '</tbody></table>';
}
// abre/fecha o DRE completo do CT-e clicado
function ancDtLinha(tr, i) {
  const nx = tr.nextElementSibling; if (nx && nx.classList.contains('dt-det')) { nx.remove(); return; }
  const x = (window._dtVis || [])[i]; if (!x) return;
  const c = x.c, d = document.createElement('tr'); d.className = 'dt-det';
  d.innerHTML = `<td colspan="12" style="background:#fff;padding:10px 14px;white-space:normal"><div style="font-size:.78rem;color:#475569;margin-bottom:6px"><b>CT-e ${cadEsc(c.minuta)}</b> · ${cadEsc(c.cliente)} · ${cadEsc(c.servico)} · ${cadEsc(c.destino)} · ${ancFmt(c.peso, 1)} kg · NF R$ ${ancFmt(c.nf || 0, 2)} · alíquota de ICMS do CT-e ${ancFmt(x.a.a * 100, 2)}%${Math.abs(x.F1 - x.F0) > 0.004 ? ` · frete ${ancFmt(x.F0, 2)} → ${ancFmt(x.F1, 2)} com o reajuste` : ' · frete sem reajuste (CT-e fora da tabela, divergente ou reajuste zero)'}</div>${dtTabelaDre([x.h, x.b], _dtP, 'dt-aud')}</td>`;
  tr.after(d);
}
function ancDtCsv() {
  const cab = ['Minuta', 'Data', 'Cliente', 'Serviço', 'Destino', 'Peso', 'Frete hoje', 'Frete com reajuste', 'Faturamento nova trib. (com reajuste)', 'Resultado hoje', 'Resultado nova trib. (com reajuste)', 'Resultado final nova trib. (com reajuste)'];
  const f = v => String(Math.round(v * 100) / 100).replace('.', ',');
  const linhas = dtOrdenar().map(x => [x.c.minuta, x.c.data, x.c.cliente, x.c.servico, x.c.destino, f(x.c.peso), f(x.F0), f(x.F1), f(x.b.fat), f(x.h.pre), f(x.b.pre), f(x.b.fin)]);
  const csv = '\ufeff' + [cab].concat(linhas).map(r => r.map(s => '"' + String(s).replace(/"/g, '""') + '"').join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'DRE nova tributacao.csv'; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
