# Bootstrap seguro do primeiro OWNER (MYLLER) — Vercel/Preview/Production

## O que este mecanismo faz
- Cria **apenas o primeiro** usuário `OWNER` ativo no banco alvo.
- Execução **manual** (script local/CLI). **Não** existe endpoint HTTP para isso.
- **Não** roda em build, deploy, startup da app ou Function.
- **Não** sobrescreve admin existente. Se já houver OWNER ativo, aborta.
- **Não** imprime senha, hash, token ou segredo.

## Pré-requisitos
- Acesso autorizado ao ambiente alvo (Preview ou Production).
- `DATABASE_URL` do **ambiente correto** (Preview ou Production) disponível apenas na sessão local/terminal.
- Migrations já aplicadas no banco alvo (não executar migrations remotamente por este procedimento).
- Node/npm instalados localmente.

## Variáveis (temporárias, somente na sessão do terminal)
Obrigatórias:
- `DATABASE_URL` = connection string do banco **do ambiente alvo** (não reutilizar banco de Preview em Production).
- `BOOTSTRAP_TARGET_ENV` = `preview` ou `production`
- `BOOTSTRAP_CONFIRM` = `CREATE_FIRST_OWNER`

Credenciais do OWNER (não versionar):
- `OWNER_BOOTSTRAP_EMAIL` = e-mail do proprietário
- `OWNER_BOOTSTRAP_PASSWORD` = senha forte (mesmas regras do sistema)

Opcional:
- `OWNER_BOOTSTRAP_NAME` = nome (padrão: "Proprietária MYLLER")

## Comando exato (Preview) — executar manualmente
> Execute no diretório do backend. Defina as variáveis na **mesma sessão** do PowerShell (não salve em arquivo versionado). Substitua os placeholders pelos valores reais **apenas no seu terminal**.

```powershell
cd C:\Users\kitiz\AppData\Local\Temp\myller-fullstack-integration\backend

$env:DATABASE_URL="postgresql://USUARIO:SENHA@HOST:5432/BANCO_PREVIEW?sslmode=require"
$env:BOOTSTRAP_TARGET_ENV="preview"
$env:BOOTSTRAP_CONFIRM="CREATE_FIRST_OWNER"
$env:OWNER_BOOTSTRAP_EMAIL="email-do-proprietario@exemplo.com"
$env:OWNER_BOOTSTRAP_PASSWORD="SenhaForteAqui"

npm run owner:bootstrap
```

O comando mostra apenas identificação **não sensível** do banco (host/db/protocolo) e o ambiente alvo. Confirme que o host/db são do **Preview** antes de prosseguir.

## Como obter a DATABASE_URL correta (sem expor segredo)
- Na Vercel: Projeto MYLLER (correto) → Settings → Environment Variables → `DATABASE_URL` do ambiente **Preview**.
- Copie apenas para a sessão local temporária; não cole em chats/logs/arquivos versionados.
- Não use DATABASE_URL de Production quando o alvo for Preview.

## Verificação do acesso
1. Abra o painel admin do ambiente Preview.
2. Faça login com o e-mail definido.
3. Confirme que o role é `OWNER` e que as configurações críticas (pagamentos) estão acessíveis.
4. Remova as variáveis temporárias da sessão:

```powershell
Remove-Item Env:\DATABASE_URL,Env:\BOOTSTRAP_TARGET_ENV,Env:\BOOTSTRAP_CONFIRM,Env:\OWNER_BOOTSTRAP_EMAIL,Env:\OWNER_BOOTSTRAP_PASSWORD,Env:\OWNER_BOOTSTRAP_NAME -ErrorAction SilentlyContinue
```

## Recuperação de acesso (sem criar outro OWNER indevidamente)
- Se esqueceu a senha: use o fluxo de recuperação/alteração de senha administrativa já existente (ou redefinição controlada pelo backend com hash), **não** crie novo OWNER.
- Se o OWNER existe mas está inativo: reative manualmente via SQL administrativo autorizado (somente com confirmação do ambiente) ou procedimento interno revisado; não rode bootstrap.
- O bootstrap aborta automaticamente quando já existe OWNER ativo.

## Production (procedimento separado — somente com autorização expressa)
- Usar `BOOTSTRAP_TARGET_ENV=production` e a `DATABASE_URL` de **Production**.
- Confirmar backup/rollback e janela de mudança.
- Nunca reutilizar conta/banco de Preview.
- Não executar migrations remotamente como parte deste comando.

## Segurança / limites
- Senha validada pelas regras do projeto; hash usa o mesmo algoritmo (`scrypt`) do sistema.
- Operação transacional e idempotente (bloqueia se OWNER já existe / e-mail duplicado).
- Sem logs de segredos. Sem endpoint público. Sem execução automática.
