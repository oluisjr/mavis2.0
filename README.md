# MAVIS 2.0 | Monitoramento e Análise de Variáveis Industriais de Soldagem

Aplicação local em Python e FastAPI, com gráficos interativos em Plotly. O MAVIS consulta um único Parquet e funciona sem CDN.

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

## Validação de avisos e probabilidade observada

O conversor incorpora o resultado retrospectivo na mesma base Parquet. Use `--paradas` para indicar outra planilha no formato do apontamento. O alvo são corretivas elétricas inesperadas nos componentes cadastrados da soldadora LZG1. Linhas contíguas são reunidas em episódios. O vínculo entre paradas e curvas usa horário. Registros com uma ligação de ativo verificada são necessários para validar uma previsão operacional.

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

## Avaliação pelo GitHub Pages

A publicação pública está em https://oluisjr.github.io/mavis2.0/ e utiliza
**dados inteiramente simulados**, identificados no painel. São 12 receitas,
48 cenários selecionáveis e quatro sensores. Os gráficos de linha, barras e
3D, os percentis, os intervalos de confiança e o cenário de oito horas são
calculados sobre a base sintética. O desempenho exibido é de uma simulação.

A página inicial encaminha para a aplicação em `docs/`. O Pages pode usar
**main / (root)**, como está configurado, ou **main /docs**. Os arquivos são
estáticos e não exigem senha. A versão Python suporta as consultas completas
por materiais e datas com a base local do operador.

Para reproduzir a demonstração pública:

```sh
python -m pip install -r requirements.txt
python -m scripts.gerar_demonstracao --saida /tmp/mavis-demo
python -m scripts.exportar_pages --base /tmp/mavis-demo/soldas.parquet --paradas /tmp/mavis-demo/paradas-simuladas.xlsx --demonstracao
```

Para exportar uma base operacional local, use `--base` e `--paradas` com seus
arquivos. A publicação de dados operacionais em repositório público exige
confirmar previamente os dados autorizados para divulgação.
