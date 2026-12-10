# Cinco tokens de acesso ao MAVIS

O usuário entra com um token de acesso. Não existe e-mail, senha, OAuth ou envio
de mensagem no fluxo do app. O login administrativo do Supabase é separado.

Há exatamente cinco posições: **01 administrador** e **02–05 consulta**.
Em **Acessos e rastreabilidade → Gerenciar os cinco tokens**, o administrador
cadastra identificação, responsável, área, finalidade, validade e estado. Pode
bloquear ou substituir cada token. Substituir fecha todas as sessões daquele
token; a credencial anterior deixa de funcionar imediatamente.

O histórico identifica a **credencial utilizada**, não prova a identidade física
da pessoa. Distribua um token por pessoa e preencha o responsável. Alterações
preservam a identificação original nos registros anteriores.

## Funcionamento

- Tokens e sessões têm 256 bits aleatórios. Somente seus SHA-256 ficam no banco.
- A Edge Function `mavis-access` valida o token no servidor e abre uma sessão
  independente, com validade máxima de oito horas, armazenada em `sessionStorage`.
  O token original não fica salvo no navegador. Fechar a aba remove a sessão
  local; a sessão no servidor vence no prazo, sem inventar um evento de saída.
- Toda nova consulta verifica a sessão, validade e bloqueio no banco. O cliente
  usa apenas a chave publicável. A chave de servidor fica no ambiente da função.
- A função aceita apenas leituras das quatro tabelas operacionais, com campos e
  filtros permitidos. Não é um proxy genérico de banco. Escritas operacionais,
  tabelas privadas, RPC arbitrária e origens web diferentes são recusadas.
- Tabelas privadas usam RLS sem políticas de acesso para navegador. O RPC de
  controle é `SECURITY INVOKER`, restrito a `service_role`. Dados operacionais
  não aceitam mais o antigo acesso direto por contas do Supabase Auth.
- Rastreabilidade inclui entrada confirmada/recusada, saída confirmada, consulta
  solicitada, alterações de cadastro e substituição de token; data do servidor,
  referência de sessão/evento, IP informado pelo gateway e navegador informado
  pelo dispositivo. Não se armazena o token nem o segredo de sessão nos eventos.
- O administrador vê as cinco credenciais e todos os eventos; consulta vê somente
  seu próprio histórico. A interface mostra os últimos 200 registros por filtro.
- Há limite de 20 entradas recusadas em cinco minutos por IP observado. IP e
  navegador são contexto, não prova de identidade ou localização.

## Implantação

1. Aplicar `schema.sql` e `token-access.sql`.
2. Gerar cinco segredos com fonte criptográfica, guardar uma cópia privada para
   entrega e gravar somente seus hashes nos respectivos slots. Não inserir os
   segredos neste repositório, migrations, logs, issues ou configuração pública.
3. Publicar `functions/mavis-access/index.ts` e `handler.js` com `verify_jwt=false`.
   A função faz sua própria autenticação; usa os segredos já fornecidos pelo
   ambiente gerenciado do Supabase. Não pede novos segredos ao usuário.
4. Publicar o cliente com `python -m scripts.publicar_supabase --url ...
   --chave-publicavel sb_publishable_...`.
5. Aplicar `token-only-reads.sql` para desativar as permissões antigas. Os dados e
   registros anteriores permanecem preservados.
6. Executar `test_token_access.sql` (transação revertida) e os testes Node.

A implantação atual usa o projeto Free existente, sem SMTP e sem contratação de
serviços. Continuam valendo as franquias gratuitas de banco e Edge Functions;
nenhum plano pago foi ativado.
