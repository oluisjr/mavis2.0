# MAVIS 2.0 | Monitoramento e Análise de Variáveis Industriais de Soldagem

Monitoramento de soldagem com interface clara, gráficos de linha e barras, estatística por receita e controle do processo. A versão publicada consulta dados reais no Supabase com cinco tokens de acesso com rastreabilidade. A versão local em Python/FastAPI consulta Parquet e funciona sem CDN.

## Executar no Windows

Com Python 3.11 ou superior, na pasta do projeto:

```powershell
python -m pip install -r requirements.txt
python -m scripts.importar_soldas
python inicio.py
```

Abra [http://127.0.0.1:8000](http://127.0.0.1:8000). Use `python inicio.py --port 8768` para escolher outra porta. Depois da importação, basta iniciar a aplicação para abrir o histórico.

O endereço padrão aceita acesso somente na máquina local. Defina `VALID_PASSWORDS` no ambiente ou em `.env` para exigir senha, inclusive localmente. `MAVIS_PARQUET` permite indicar outro caminho da base. `SENSORES_INDISPONIVEIS` lista os canais desabilitados e tem `TEMPERATURA` como padrão.

## Atualizar o arquivo de dados

Acrescente os arquivos `WeldNo_*.txt` a `dados/` ou a subpastas dessa pasta e execute o conversor novamente. Ele escreve e valida uma nova versão antes de substituir `data/soldas.parquet`. Se a importação falhar, o arquivo publicado continua disponível. Use `python -m scripts.importar_soldas --help` para informar caminhos diferentes.

O conversor reúne os TXT e os Parquets anteriores por receita. Quando disponível, importa também as soldas presentes apenas na aba `Dados Completos` do Excel. Esses registros aparecem como **Resumo**. O Parquet guarda os pontos com os valores de aquisição e um resumo por solda em blocos próprios. O app usa os resumos para consultar o histórico e lê os blocos de pontos ao abrir uma curva individual.

## Ler os gráficos

- **Monitor.** Cada indicador abre com os quatro gráficos aprovados. Por solda desenha todos os pontos do registro selecionado e a faixa da referência por posição. Diário, Mensal e Anual mostram o P90 da oscilação entre soldas e marcam o maior pico local do período. Os filtros atualizam os quatro gráficos e a leitura abaixo deles.
- **Tendência das oscilações.** Em cada curva, o resíduo local é a distância absoluta da leitura à mediana móvel de nove pontos. O P99 desses resíduos mede a oscilação da solda. Seu máximo preserva uma excursão curta. A leitura global compara grupos dos dias iniciais e finais do recorte. A taxa por solda compara o P99 na sequência de até 30 anteriores da mesma receita, material e `MeasP`, até a selecionada.
- **Curvas comparáveis.** O relevo 3D mostra a diferença entre cada leitura e a mediana no mesmo `ID_PONTO`. Todas as soldas na malha compartilham a referência, calculada com 12 a 30 curvas anteriores à sequência exibida, da mesma receita, materiais e `MeasP`. Azul indica desvio abaixo da mediana e laranja indica acima. O seletor também oferece a cascata de medições originais e as duas vistas em 2D.
- **Oscilações no ciclo.** O segundo relevo mostra a distância de cada leitura à mediana móvel centrada de nove pontos da própria solda. Assim é possível localizar picos curtos dentro da janela de curvas comparáveis.
- **Trajetória entre sensores.** Cada ponto reúne três leituras simultâneas da solda selecionada. A linha pontilhada reúne as medianas históricas por posição. Em 2D, a cor representa o terceiro sensor.
- **Registro completo.** A curva mantém o `ID_PONTO` original. A faixa P05–P95 usa até 30 curvas anteriores comparáveis. Cada posição requer 12 valores. O registro reúne a tendência mensal da receita, a sequência de soldas, as dimensões, os saltos entre pontos, os picos locais e todos os trechos contíguos acima ou abaixo da faixa.

A análise abaixo do gráfico compara a mediana dos primeiros e últimos 20% dos valores válidos. O IC95% em unidades de engenharia é estimado por 500 reamostragens em blocos, quando cada ponta tem ao menos quatro registros. A triagem sinaliza aumento acima de um passo da leitura bruta e de 5% quando há base percentual e o intervalo aponta aumento. Picos isolados e tendências inconclusivas têm mensagens próprias. O perfil recebe um aviso se um trecho contínuo fora da faixa cobre pelo menos metade dos pontos válidos. O índice do ponto indica posição registrada no ciclo. As escalas dos sensores ficam em `app/config.py`.

## Períodos na visão da operação

Os botões 7, 30 e 90 dias, todo o histórico e o período personalizado definem o intervalo inclusivo mostrado na visão. O histórico, o resumo, a comparação dos sensores e o gráfico de paradas usam esse mesmo intervalo. O tempo de cada parada é limitado às datas selecionadas e não é filtrado por receita.

A análise por solda usa até as 30 soldas mais recentes da receita e dos filtros de materiais **dentro** do intervalo, com pelo menos oito leituras válidas para comparar as pontas. A comparação dos sensores divide as leituras válidas do intervalo em duas metades cronológicas e exige quatro leituras em cada metade. São análises descritivas; contextos de materiais, dimensões ou MeasP distintos são sinalizados, pois podem alterar a interpretação. Não são um diagnóstico de falha.

Curvas individuais são exibidas apenas para soldas do intervalo. A referência histórica de uma curva pode usar soldas anteriores ao intervalo, sempre identificada como referência; ela não é misturada às curvas exibidas no recorte. Caso não haja dados suficientes, a tela informa a quantidade disponível.

## Validação de avisos e probabilidade observada

O conversor incorpora o resultado retrospectivo na mesma base Parquet. Use `--paradas` para indicar a lista de paradas. O alvo são as corretivas elétricas inesperadas da soldadora LZG1, nos componentes de 075 a 084. Linhas contíguas são reunidas em episódios. O vínculo entre paradas e curvas usa horário. Registros com uma ligação de ativo verificada são necessários para validar uma previsão operacional.

Cada previsão retrospectiva usa a mediana dos escores de até oito soldas elegíveis nas oito horas anteriores, com mínimo de três. Cada escore usa somente soldas de horário anterior do mesmo contexto, até 48 com mínimo de 12. A regra por curva compara amplitude, P99 local e maior pico com a referência. A regra por média serve como comparação. O limiar de cada regra é o P90 dos escores em turnos sem evento no trecho inicial de 60% do calendário. Os turnos seguintes ficam reservados ao teste. Origens com a linha em parada ou com histórico insuficiente ficam fora do cálculo.

O painel mostra a frequência observada de parada registrada com e sem aviso, IC95% de Wilson, avisos úteis com ao menos 30 minutos de antecedência, avisos sem registro de parada por 100 janelas, AUC-ROC e Brier. Os intervalos de Wilson são descritivos e binomiais. Desempenho prospectivo depende de testar novos períodos e de confirmar escopo, cobertura e rótulos. [Avaliação temporal em manutenção preditiva](https://arxiv.org/abs/2105.12818) · [Intervalos para proporções](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm)

## Monitor claro e cenário de falha

A página inicial reúne os sensores, o relevo 3D interativo, as tendências das médias
e das oscilações e os últimos episódios de manutenção por componente. O histórico
completo continua em `/soldas`. Os filtros e a solda selecionada atualizam as análises.

Reimporte a base após esta atualização para incluir as frequências de calibração
do cenário de oito horas. A estimativa experimental usa o estado de aviso do escore
por curvas e a frequência de parada desse estado na calibração, suavizada por
`(casos + 0,5)/(janelas + 1)`. O painel mostra o IC95% de Wilson da frequência,
o teste temporal separado e a cobertura dos apontamentos. A origem da estimativa
é o horário da solda selecionada. Dados posteriores a essa origem são excluídos.
`MAVIS_PARADAS` permite selecionar o arquivo de apontamentos exibido no painel.

## Testes

```powershell
python -m pip install pytest httpx
python -m pytest -q
python -m scripts.check_weld_full
```

## Aplicação publicada e dados reais

Acesse https://oluisjr.github.io/mavis2.0/docs/. A entrada usa somente um token.
Há cinco credenciais: uma de administração e quatro de consulta. Em **Acessos e
rastreabilidade**, o administrador identifica o responsável, área, finalidade e
validade de cada token, consulta o histórico e bloqueia ou substitui credenciais.
Cada consulta verifica a autorização no servidor; sessões duram até oito horas.

O Pages publica apenas o cliente. Curvas, resumos, manutenção, hashes das
credenciais e eventos ficam no Supabase. Tokens não são publicados no código.
Não há envio de e-mail nem contratação de SMTP. Use uma credencial por pessoa:
o histórico identifica o token usado. Instruções de implantação e limites estão
em [supabase/AUTH.md](supabase/AUTH.md). Nenhum plano pago foi ativado.

Materiais, datas, receita e solda consultam a base protegida. O histórico permite
buscar qualquer solda do recorte e paginar. **Atualizar** limpa o cache de dados.
A seção de receita apresenta médias das médias por solda, CV e controle histórico
por contexto. As comparações de controle conservam materiais, MeasP, espessuras e
larguras. Selecionar uma solda antiga exclui observações posteriores dessa seção.
O monitor de curvas mantém o contexto original de receita/materiais/MeasP e indica
esse escopo. Temperatura continua desabilitada até confirmação operacional.

Para reconstruir a publicação:

```sh
npm ci
npm run build:vendor
python -m scripts.publicar_supabase --url https://SEU-PROJETO.supabase.co --chave-publicavel sb_publishable_SUA_CHAVE
```

O Pages usa `main / (root)` e encaminha para `docs/`. O publicador remove snapshots
locais de `docs/data/`. As tabelas e políticas estão em `supabase/schema.sql`.
As permissões e o gateway de tokens estão em `supabase/token-access.sql` e
`supabase/functions/mavis-access/`. Acesso direto por contas antigas foi
desativado por `supabase/token-only-reads.sql`.

## Leitura para operação e saúde pelos sensores

O painel usa frases curtas, cores e ações de verificação. Os gráficos e valores
estatísticos permanecem disponíveis; intervalos, definições e avaliação do modelo
ficam em seções expansíveis. O login tem layout próprio, adaptação para celular,
botão para mostrar o token e estado de carregamento. A referência visual aprovada
está guardada em `design/` e na tag `login-aprovado-2026-12-10`.

A saúde é um **índice de condição dos sinais**, de 0 a 100, por circuito associado
a cada sensor. Não é probabilidade de falha, vida útil restante, diagnóstico do
componente físico ou garantia de operação segura. O cadastro de ativos ainda
precisa confirmar a associação entre sensores e componentes de manutenção.

O índice usa exclusivamente o perfil da solda selecionada e referências anteriores:
percentual fora de P05–P95 acima de 15%; duração contínua fora da faixa acima de
50%; pico acima do limite robusto; mudança da média confirmada pelo IC95%, acima
de 2%; aumento confirmado da oscilação, acima de 5%. Esses sinais são normalizados;
o maior desvio reduz a nota de 100 até 0. Variação relevante ainda incerta limita a
nota a 84. As regras e os cortes são exploratórios e exigem validação operacional.

Faixas: 85–100 verde (dentro do padrão), 65–84 amarelo (acompanhar), 40–64 laranja
(verificar), 0–39 vermelho (verificar agora). A nota da soldadora segue o pior sinal
avaliado; cobertura parcial fica explícita. São necessárias 12 referências com
curva, leituras válidas e medidas de pico. Sem evidência suficiente a nota fica
ausente e cinza, nunca zero ou verde por preenchimento. A tendência global do
recorte não entra na nota, para não usar observações posteriores à solda escolhida.

A previsão de oito horas permanece separada e marcada como em teste. Histórico
de manutenção sem cobertura não produz indicador verde de segurança. Nenhum dos
índices aciona parada ou correção física automaticamente.

## Pipeline dos TXT WeldNo

O pipeline lê uma pasta ou ZIP, registra SHA-256 por arquivo, valida o cabeçalho,
a sequência e quantidade de pontos e identifica duplicatas e conflitos. Reconhece
também o arquivo `PMS-DATA-BUFF.txt` pelo identificador no cabeçalho. A
atualização incremental une a base anterior aos novos TXT, exige igualdade de
aquisição/contexto para soldas repetidas e preserva a base anterior em caso de
conflito. Não transforma arquivos inválidos em leituras zeradas.

```powershell
python -m pip install -r requirements-pipeline.txt
python -m scripts.pipeline_weldno --txt "$env:USERPROFILE\Desktop\weldno" --base-atual data/soldas.parquet --saida data/pipeline --paradas "data/Copiar de Lista de paradas LZC.xlsx" --supabase
```

Também aceita `--txt weldno.zip`. Sem `--txt` nem `--base`, procura `weldno` na
Área de Trabalho **da máquina que executa o comando**. Para apenas analisar a
base já consolidada:

```sh
python -m scripts.pipeline_weldno --base data/soldas.parquet --saida data/pipeline
```

Saídas: `receitas.json`, `indicadores.csv`, `resumo.md`, `proveniencia.json` e o
histórico de execuções em `auditorias/`. Com novos TXT, gera `soldas.parquet`.
O relatório separa os contextos e calcula média, mediana, dispersão, CV, quantis,
mudança temporal, IC95% por bootstrap em blocos, faixa robusta, EWMA e CUSUM.
O relatório offline usa 1.000 reamostragens; o navegador usa 500, com gerador
reprodutível próprio. Estimativas centrais e curvas são as mesmas; extremos dos
intervalos podem variar pela reamostragem.

O painel **Padrão da receita** mostra o valor típico (mediana) e as faixas
históricas P05 a P95 para a média de cada sensor. A faixa geral exige 12 soldas e
descreve a receita inteira. A comparação da solda em foco usa as primeiras 30
soldas anteriores com leitura válida, mesmos materiais, espessuras, larguras e
MeasP. Sem 30 equivalentes, o painel mostra a quantidade disponível. O relatório
`receitas.json` guarda `faixa_geral` e `padrao_historico`, com os identificadores
das soldas de referência por contexto.

Com `--supabase`, prepara `supabase/manifest.json` e lotes SQL com checksums.
A calibração usa a lista principal de paradas e reserva um período posterior para
teste. Use `--paradas-anteriores` para incluir outras listas no histórico exibido.
O processo não promove uma frequência descritiva a causa confirmada ou previsão
validada. Cpk/Ppk não são calculados sem limites de especificação de engenharia.

Para sincronizar, configure `MAVIS_DATABASE_URL` no ambiente do operador com a
conexão administrativa do projeto (nunca no frontend ou no Git). A sincronização
valida hashes, usa exclusão mútua e confere os lotes em tabelas temporárias.
Só insere soldas e curvas novas. Conteúdo diferente para o mesmo identificador
cancela a transação. A publicação dos indicadores só acontece depois da conferência
dos identificadores e das contagens de soldas, curvas e pontos. Use `--sincronizar`
no pipeline para preparar e publicar em uma única execução.

```sh
python -m scripts.sincronizar_supabase --lotes data/pipeline/supabase --verificar
python -m scripts.sincronizar_supabase --lotes data/pipeline/supabase
```

Execute a importação quando houver um novo lote. Uma pasta sincronizada pelo
Google Drive pode ser indicada em `--txt`.

Os dados brutos e relatórios operacionais ficam em `data/`, ignorado pelo Git.
A demonstração sintética continua reproduzível pelos scripts
`gerar_demonstracao` e `exportar_pages`, em um diretório de saída separado.

Validação do cliente: `npm test`. Validação Python: `python -m pytest -q`.
