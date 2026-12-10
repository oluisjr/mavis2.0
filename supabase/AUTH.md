# Acesso gratuito ao MAVIS

A aplicação usa Supabase Auth para proteger os dados operacionais. O acesso ao
MAVIS é separado do login administrativo no dashboard do Supabase. A integração
OAuth do conector também é uma autorização administrativa separada.

O acesso padrão é e-mail e senha da conta do MAVIS, sem enviar e-mail a cada
entrada. Mantém as mesmas políticas RLS e a lista de contas autorizadas. O app
não cria, troca nem divulga senhas administrativas.

O projeto está no plano Free. Auth inclui 50.000 usuários ativos mensais no plano
gratuito na consulta de 10/12/2026. O SMTP embutido permite atualmente 2 mensagens
por hora por projeto, somente para os e-mails dos membros da organização; esse
limite pode mudar e vale em todos os planos. Fazer upgrade não aumenta o limite
desse remetente. Para envio geral, é necessário SMTP próprio; eventuais custos e
franquias dependem do provedor escolhido. Nenhum serviço adicional foi contratado.

## Habilitar somente código por e-mail

No dashboard do projeto, configure:

1. Authentication → URL Configuration: Site URL
   `https://oluisjr.github.io/mavis2.0/docs/` e a mesma URL nos redirects permitidos.
2. Authentication → Email Templates → Magic Link: substitua o conteúdo pelo
   arquivo [magic-link.html](email-templates/magic-link.html).
3. Em Confirm Signup, use [confirmation.html](email-templates/confirmation.html).
4. Preserve a confirmação de e-mail habilitada. Ajuste a expiração do OTP para
   600 segundos em Sign In / Providers → Email.

Os modelos usam `{{ .Token }}` e não `{{ .ConfirmationURL }}`. A função
`signInWithOtp` continua sendo a mesma; o modelo define se chega link ou código.
A aplicação valida somente os números com `verifyOtp({email,token,type:'email'})`.
Não é necessário abrir um link, copiar uma URL, cadastrar um aplicativo OAuth ou
comprar um plano. Contas precisam existir e estar autorizadas antes do envio.

Depois de **salvar e conferir** os modelos no projeto, publique com
`python -m scripts.publicar_supabase ... --otp-pronto`. Sem essa opção, o site
oferece somente e-mail e senha e não envia links de acesso incorretos.

Referências oficiais:
- https://supabase.com/docs/guides/auth/auth-email-passwordless
- https://supabase.com/docs/guides/auth/auth-smtp
- https://supabase.com/pricing
