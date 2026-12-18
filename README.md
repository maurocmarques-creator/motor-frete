# Motor de Frete (PortoEx)

Módulo reaproveitável com **Cadastro** (Serviço, Tabela, Trecho, ICMS, Cidade), **Simulador** e **Auditoria**
de frete. Um arquivo só (`dist/motor-frete.js`, com CSS e telas embutidos); qualquer site inclui e chama
`MotorFrete.iniciar(...)`.

Origem: extraído do Indicador Forte Transportes (`forte.portoexapps.com.br`), set/2026.

## Uso

```html
<div id="motor"></div>
<script src="https://maurocmarques-creator.github.io/motor-frete/dist/motor-frete.js"></script>
<script>
  MotorFrete.iniciar({
    alvo: '#motor',                    // onde montar
    projeto: 'nome_do_cliente',        // obrigatório: separa os dados do projeto
    editores: ['mauro.cesar@portoex.com.br', 'brenda.elicia@portoex.com.br'],
    auditoria: { linhas: minhasMinutas },   // opcional (sem isso a aba Auditoria não aparece)
  });
</script>
```

- **Versão fixa** (não recebe mudanças novas): `https://cdn.jsdelivr.net/gh/maurocmarques-creator/motor-frete@v1.0.0/dist/motor-frete.js`
- **Sempre a última**: o link do GitHub Pages acima (cache de até ~10 min).
- Depende de `@supabase/supabase-js@2` e SheetJS (`xlsx`): o módulo carrega sozinho se a página não tiver.
- O pacote roda isolado (não cria variáveis soltas na página), exceto `window.MotorFrete` e as funções que as
  telas chamam (`simular`, `salvarTabela`, `audDetalhe`...). Não use numa página que já defina funções com esses nomes.

## Opções de `MotorFrete.iniciar`

| Opção | Padrão | O que faz |
|---|---|---|
| `alvo` | — | Elemento ou seletor onde o motor é montado |
| `projeto` | — | Nome curto do projeto; as chaves no banco viram `<projeto>_servicos`, `_tabelas`, `_trechos`, `_simulacoes` |
| `editores` | `[]` | E-mails que podem incluir/editar/excluir e ver a Auditoria |
| `identidade` | login do Cloudflare Access | `async () => 'email'` — de onde vem o e-mail de quem está usando |
| `todosEditam` | `false` | `true` libera edição para todos (só para teste) |
| `abas` | `['cadastro','simulador','auditoria']` | Quais abas mostrar. `'analise-custo'` (v1.1.0; v1.2.0: filtros múltiplos, trecho Cidaten, estatísticas por faixa) é opcional e não entra por padrão |
| `abaInicial` | `simulador` | `cad-servico`, `cad-tabela`, `cad-grupo`, `cad-icms`, `cad-cidade`, `simulador`, `auditoria`, `analise-custo` |
| `auditoria.linhas` | — | Array (ou função que devolve array) com as minutas — formato abaixo |
| `auditoria.mapear` | — | `r => ({...})` para converter as linhas do projeto para o formato do motor |
| `auditoria.publica` | `false` | `true` mostra a Auditoria para quem não é editor |
| `chaves` | por projeto | Sobrescreve as chaves no banco: `{servicos, tabelas, trechos, simulacoes, icms, cidades}` |
| `supabase` | Supabase PortoEx | `{url, chave}` |

**Dados compartilhados entre projetos**: `cadastro_icms` (alíquotas UF×UF) e `cadastro_cidades` (5.571 municípios IBGE).
**Por projeto**: serviços, tabelas, trechos (grupos de cidades) e simulações salvas.

> Indicador Forte (dados já existentes) — ao migrar, usar
> `chaves: { servicos: 'forte_servicos', tabelas: 'cadastro_tabelas', trechos: 'cadastro_trechos', simulacoes: 'simulacoes_frete' }`.

## Formato da linha da Auditoria

Uma linha por minuta/CT-e. Obrigatórios para calcular: `SERVICO` (nome igual ao do Cadastro > Serviço),
`DATA EMISSAO` (`AAAA-MM-DD`, define a versão da tabela), origem, destino, pesos, valor da NF e `FRETE TOTAL`.

| Campo | Exemplo | Uso |
|---|---|---|
| `MINUTA`, `CTE`, `NF_DOC` | `'299466'` | identificação e busca |
| `DATA EMISSAO` | `'2026-09-01'` | vigência da tabela; `MES` é calculado se faltar |
| `SERVICO` | `'SUBCONTRATO_ECONOMICO'` | casa com o Cadastro > Serviço |
| `TABELA_PORTAL` | `'FORT_ECONOMICO__2026'` | só exibição |
| `COTACAO` / `COTACAO_NUM` | `'S'` / `'92037'` | com cotação → status "Cotação" (fora dos divergentes) |
| `ORIG_CIDADE`, `ORIG_UF` | `'ITAJAI'`, `'SC'` | origem |
| `EFF_CIDADE`, `EFF_UF`, `EFF_LOCAL` | `'BELO HORIZONTE'`, `'MG'`, destinatário | destino |
| `NF VALOR` | `185031.97` | GRIS, Advalorem, % sobre NF |
| `PESO_REAL`, `M3` | `485.06`, `3.523` | peso considerado = maior entre real e m³ × fator da tabela |
| `PESO_CUBADO`, `PESO_CALC` | `1056.9` | só exibição (pesos do sistema de origem) |
| `FRETE TOTAL` | `5894.15` | valor cobrado, comparado com o da tabela |
| `TX. ENTREGA`, `TX. COLETA`, `TX. GRIS`, `TX. PEDAGIO`, `TX. DESPACHO`, `TX. OUTROS`, `TX. NOTA`, `TX. FRETE PESO`, `FRETE TAS`, `FRETE TRT`, `FRETE TDE`, `FRETE SET/CAT`, `VALOR ICMS` | números | detalhe do "Excel (portal)" |

## Aba Análise de custo (v1.1.0; v1.2.0: filtros múltiplos, trecho Cidaten, estatísticas por faixa)

Ative com `abas: ['cadastro','simulador','auditoria','analise-custo']`. Não usa o banco: a **tela 147 do Brudam**
(relatório de custo por operação, `.xls`/HTML do próprio Brudam ou `.xlsx`) é importada na própria aba
(arrastar o arquivo ou "Escolher arquivo"); os dados ficam só na memória da página.

- **Filtros:** serviço (`SERVICO`), base (`BASE`) e cliente (`CLIENTE TOMADOR`). Por padrão ficam fora CT-e complementar, serviço de repasse e serviço logístico (caixa desmarcável).
- **Quadros:** frete, custo de coleta, transferência e entrega (cada um com **média** = soma dos custos ÷ soma dos pesos e **mediana** por CT-e), soma ICMS + seguro + outros + impostos + comissão, lucro e margem.
- **Análise estatística:** média, mediana, P25, P75 e máximo do custo/kg, por faixa de peso ou por responsável (transportadora); linhas com menos de 5 CT-e ficam com aviso.
- **Trecho (padrão Cidaten):** a cidade de destino é cruzada com o trecho = UF + tarifa da planilha Cidaten (ex.: `SP CAPITAL`, `SP INTERIOR 3`), lido de `dist/cidaten-trechos.json` (gere com `python gerar-cidaten.py "caminho\Cidaten_....xlsx"` quando a planilha mudar). Há filtro de trecho com várias escolhas; "Importar trechos/zonas" troca o padrão por um arquivo (`Nome Zona` + `Cidade - UF`) e "Voltar ao padrão" desfaz.
- **Aba "Reajuste de tabela" (v1.5.0):** importa a tabela de venda do cliente (Excel extraído do Brudam por trecho, com a aba "Por Cidade"), guarda no banco (chave `<projeto>_reajustes`; sem permissão de edição, só no navegador) e recalcula o histórico filtrado: frete = (mínimo até a franquia + excedente × R$/kg + advalorem × NF + pedágio por fração + TDE) ÷ (1 − alíquota do próprio CT-e, ICMS ÷ frete). Antes de reajustar, confere a tabela com o frete real de cada CT-e (confere / confere sem TDE / divergente / cidade fora da tabela); só os que conferem são reajustados (os divergentes ficam de fora ou recebem a mesma variação %, à escolha). Mostra resultado atual × novo, ganho, margem contra a meta (Econômico 10–15%, Expresso 15–20%, editáveis), o reajuste sugerido para cada meta, o reajuste extra por zona e exporta a tabela reajustada no mesmo formato.
- **Menu "📑 DRE Tributação" (v1.8.0):** aparece junto com a Análise de custo e **só lê** os dados dela (tela 147, filtros, minutas desmarcadas) e da aba Reajuste (tabela e reajuste atuais); não altera nenhuma outra aba. Monta o DRE de cada CT-e e do conjunto (faturamento → ICMS/CBS/IBS/PIS-COFINS/CPP → créditos → receita líquida → custos → resultado antes do IRPJ+CSLL → resultado final) em três colunas: **hoje**, **nova tributação com a tabela atual** e **nova tributação com o reajuste**. Clique no CT-e da lista para abrir o DRE campo a campo (fórmula e %). Parâmetros editáveis: cenário/ano da transição (2027–2033), CBS, IBS, redução, ICMS que resta, preço ao cliente (mantém o frete de hoje ou soma IBS/CBS por fora), IBS/CBS na base do ICMS, % de impostos (Hoje e Nova tributação), CPP, IRPJ+CSLL e crédito de IBS+CBS (padrão 10,50% sobre custo de transferência + entrega). Alíquotas padrão (CBS 8,8%, IBS 17,7%) são estimativas: confirmar com a assessoria tributária. Exporta CSV.
- **Análises salvas (v1.6.0):** o botão "Salvar análise" guarda tabela do cliente + histórico (tela 147) + frete mínimo + minutas desmarcadas + filtros + reajuste (compactado, chave `<projeto>_analise_<id>`, índice em `<projeto>_analises`). O menu **📂 Análise de Tabela** lista as análises salvas e abre cada uma sem importar nada. Reajuste por zona: o topo (Todos os itens ou cada item) replica para todas as zonas e cada zona tem os mesmos campos (Mínimo, Excedente, Advalorem, Pedágio, TDE) para ter reajuste ou desconto diferente; cada zona tem ainda a sugestão própria para a meta.
- **Gerar proposta (v1.6.3):** guarda o modelo Word da proposta (`<projeto>_modelo_proposta`) e, ao gerar, troca a tabela de fretes do modelo pela **tabela reajustada do cliente** (zonas de mesma tarifa numa linha só, TDE ao lado da zona), atualiza o pedágio das generalidades, acrescenta o item 14 (CBS e IBS) e preenche cliente, CNPJ e validade. Usa JSZip (cdnjs).
- **Lista:** custo/kg de cada CT-e; clicar no cabeçalho ordena do maior para o menor (e inverte); custo/kg acima do P75 da própria faixa de peso aparece em vermelho. Exporta para Excel.
- Colunas lidas da tela 147: `MINUTA, BASE, DATA, CLIENTE TOMADOR, SERVICO, TIPO CTE, DESTINO, VALOR NF, FRETE, PESO, RESP. COLETA/ENTREGA/TRANSF, CUSTO COLETA/ENTREGA/TRANSF, ICMS/ISS, DIFAL, C.DESPACHO, SEGURO, OUTROS, IMPOSTO, COMIS, LUCRO LIQ`.

## Regras de cálculo (resumo)

- Tabela = serviço + vigência (**válida até** + início opcional) + composição; **regras por trecho**
  (origem → destino: cidade, estado todo ou trecho cadastrado; mais específico vence).
- Faixa de peso: valor da faixa; com R$/kg excedente → valor da faixa + (peso − franquia) × R$/kg.
- Peso considerado = maior entre real e cubado (m³ × fator de cubagem da tabela).
- GRIS/Advalorem/% NF sobre o valor da NF; TDE/TAS/TRT/Despacho/SET-CAT fixos; pedágio por fração.
- "Soma ICMS" = SIM → total ÷ (1 − alíquota UF origem→destino).
- Versões: botão "Nova versão (reajuste)" encerra a vigência da anterior automaticamente.

Detalhes no topo de `src/frete-calculo.js` e `src/cadastro-tabela.js`.

## Desenvolvimento

1. Edite os arquivos em `src/` (nunca o `dist/`).
2. `python build.py` → gera `dist/motor-frete.js`.
3. Teste local: `python -m http.server 8936` e abra `teste-local.html` (não vai para o repositório; projeto `teste_claude`, editor liberado).
4. Suba a versão no arquivo `VERSION` (1.0.1 correção, 1.1.0 novidade, 2.0.0 quebra compatibilidade),
   rode o build de novo, faça commit, push e `git tag vX.Y.Z && git push --tags`.
