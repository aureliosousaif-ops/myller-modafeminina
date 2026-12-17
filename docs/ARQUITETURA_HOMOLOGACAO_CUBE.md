# MYLLER — Arquitetura de Homologação (Cube Hosting)

> Documento local. Sem operações remotas. Sem credenciais/tokens/valores secretos.
> **Fontes oficiais (fornecidas pelo proprietário, baseadas na documentação Cube Hosting):** informações de Python 3.12, site Python/Gunicorn, MySQL 8.4/Stack/limites/backup, Blob 10 GB, HTTPS automático, bind `0.0.0.0:$PORT`, limite 512 MB para sites. Tentativa de acesso direto às URLs de docs no ambiente falhou; por isso os detalhes abaixo refletem essas informações oficiais fornecidas e não devem ser ampliados por suposição.

## 1. Arquitetura final proposta

### Componentes
- **Aplicação:** um único projeto Cube do tipo **site** (Python), com **Django + Gunicorn**.
- **Frontend:** estático (`frontend/`) servido pelo **próprio Django** no mesmo domínio (WhiteNoise/static files + templates/arquivos estáticos conforme configuração), evitando dependência de roteamento multi-serviço.
- **Backend/API:** Django 5.2 + DRF (`backend_django/`), WSGI `config.wsgi:application`.
- **Banco oficial:** **MySQL 8.4** (Cube), como banco definitivo da MYLLER.
- **Storage de imagens:** **Cube Blob** como alternativa prioritária; volume persistente/S3 compatível apenas como alternativa documental se Blob não atender ao fluxo real.
- **Pagamentos:** **Mercado Pago exclusivamente Sandbox** na homologação (produção bloqueada no código atual).
- **Rede:** aplicação deve escutar em `0.0.0.0` na porta `$PORT`; HTTPS automático na Cube (conforme documentação informada).

### Fluxo
1. Usuário acessa frontend servido pelo Django (`/`, `/conta/*`, `/checkout/*`, `/admin/*`).
2. Frontend chama API relativa `/api/v1/*` no mesmo domínio.
3. Django autentica admin/cliente (cookies HttpOnly; sessão cliente revogável em DB).
4. Django persiste em MySQL 8.4.
5. Imagens de produto vão para storage persistente (prioridade Cube Blob).
6. Checkout PIX cria pagamento sandbox; webhook MP validado em homologação.

## 2. Recursos confirmados pela documentação (informados) vs dependentes

### Confirmados pela documentação oficial (informados pelo proprietário)
- Python 3.12 como versão candidata.
- Projeto tipo site Python com Django + Gunicorn.
- App deve escutar em `0.0.0.0` na porta `PORT`.
- HTTPS automático.
- Limite de 512 MB para sites.
- MySQL disponível a partir do Stack.
- MySQL 8.4 como versão alvo/oficial.
- Memória do banco descontada do plano.
- Limite documentado de 2 GB por banco.
- Backup diário e retenção de 7 dias.
- Blob de 10 GB no Stack.

### Dependem do painel/suporte Cube (NÃO CONFIRMADO)
- Fluxo exato de criação/configuração do projeto site no painel.
- Formato final aceito do `cube.json`/schema de propriedades.
- Como configurar variáveis de ambiente/segredos no painel.
- Como montar/usar Blob na prática (credenciais, endpoint, SDK/HTTP, políticas).
- Roteamento/domínio customizado e detalhes do proxy HTTPS.
- Limites exatos de CPU, I/O, conexões MySQL, política de suspensão/restart.
- Procedimento de restore de backup.

### Dependem de testes reais (NÃO CONFIRMADO)
- Build/deploy real com Python 3.12 e dependências do projeto.
- Conexão Django -> MySQL 8.4 real (charset/collation/FKs/JSONField).
- Tipo real de `customers.id` no MySQL real (não presumir CHAR(32)).
- Upload/listagem/remoção/URL de imagens no Cube Blob.
- Webhook Mercado Pago sandbox ponta a ponta em URL pública HTTPS.

## 3. Cube Blob — avaliação (sem integração)

### O que precisa ser confirmado na doc/painel Cube
- **Autenticação:** chaves/token, escopo, rotação, onde armazenar (env vars).
- **Envio:** endpoint/protocolo (S3 compatível? API HTTP própria?), tamanho máximo, content-type.
- **Leitura/URLs:** URL pública vs privada/assinada, expiração, CDN/base URL.
- **Exclusão:** API de delete, comportamento para objeto inexistente, consistência.
- **Segurança:** HTTPS, isolamento por projeto, política de acesso, não expor chaves no frontend.
- **Erros:** códigos de timeout/auth/quota/objeto não encontrado.

### Dependências necessárias (se S3 compatível)
- `boto3` no ambiente alvo (não instalado no repo atual; não adicionar indiscriminadamente).

### Adaptação local já preparada (parcial)
- `backend_django/apps/core/storage.py` suporta `local` e `s3` (opcional). Para Cube Blob, será necessário confirmar se a interface é S3 compatível; caso contrário, implementar adapter HTTP específico do Blob (mudança futura controlada).

## 4. Requisitos de hospedagem (planejamento)

- **Site:** até 512 MB RAM (limite informado). Usar 1 worker Gunicorn, poucas threads, evitar processos extras.
- **MySQL:** 8.4; memória descontada do plano; limite 2 GB por banco; backup diário com retenção de 7 dias.
- **Blob:** 10 GB no Stack (confirmar plano/consumo).
- **Processo:** `gunicorn ... --bind 0.0.0.0:$PORT --workers 1 ...` (uma instância/processo de app).

## 5. Riscos / pendências
- **BLOQUEADOR:** schema real MySQL (tipo `customers.id`, collation, FKs) não confirmado.
- **BLOQUEADOR:** frontend servido pelo Django no deploy Cube precisa validação real (static/collectstatic/paths).
- **BLOQUEADOR:** Cube Blob não integrado/testado (protocolo/auth/URLs desconhecidos no nível de implementação).
- **BLOQUEADOR:** webhook MP sandbox real não validado.
- **ALTA:** `cube.json` pode ser incompatível com schema oficial (ver runbook).
- **ALTA:** limite de 512 MB para site exige configuração conservadora.
- **MÉDIA:** reivindicação segura de conta legada pendente.
