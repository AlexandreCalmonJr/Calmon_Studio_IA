# Referência — Playbook de Resposta a Incidente

> **Quando carregar:** há suspeita ou confirmação de incidente de segurança.
> **Não carregar:** para triagem de alerta isolado; use `log_triager.md`.

## Índice
1. Primeiros 15 minutos
2. Classificação de severidade
3. Papéis
4. Conter sem destruir evidência
5. Comunicação
6. Exemplo de playbook
7. Checklist de validação

## 1. Primeiros 15 minutos
1. Registre hora e quem detectou.
2. Confirme se é real: dois sinais concordam?
3. Classifique severidade.
4. Abra canal único de comunicação.
5. Inicie contenção mínima.

Não comece apagando arquivo ou reiniciando máquina. Você perde evidência.

## 2. Classificação de severidade
- **S1:** dado de cliente exposto, serviço fora, resgate ativo. Resposta imediata, 24 horas.
- **S2:** conta administrativa comprometida, acesso indevido limitado. 4 horas.
- **S3:** tentativa sem sucesso, máquina isolada. 1 dia útil.
- **S4:** alerta de baixo risco sem confirmação. Fila normal.

Severidade muda com informação nova. Registre a mudança.

## 3. Papéis
- **Coordenador:** decide e comunica.
- **Investigador:** coleta e analisa.
- **Contenção:** aplica bloqueio e troca de credencial.
- **Comunicação:** fala com cliente, imprensa e autoridade.

Uma pessoa pode acumular papéis em time pequeno, mas o coordenador não deve investigar sozinho.

## 4. Conter sem destruir evidência
- Isole a máquina da rede, sem desligar.
- Copie disco ou registro antes de limpar.
- Preserve hash dos arquivos coletados.
- Anote cada ação com hora e autor.
- Troque credencial exposta antes de qualquer limpeza.

## 5. Comunicação
- Interno: canal único, atualização a cada 30 minutos em S1.
- Cliente: só fato confirmado, sem especulação.
- Autoridade: conforme prazo legal, com apoio jurídico.
- Depois: relatório com linha do tempo, causa, impacto e ação.

## 6. Exemplo de playbook
**Incidente:** chave de API de cliente encontrada em repositório público.

**09:10** detectado por varredura de segredo.
**09:12** severidade S2: a chave dá acesso a dado de cliente.
**09:15** coordenador assume; canal aberto.
**09:18** chave revogada e nova emitida.
**09:25** conferido uso: 240 chamadas de IP desconhecido entre 02:00 e 09:00.
**09:40** cliente avisado; escopo do dado acessado levantado.
**10:30** relatório inicial enviado.
**Dia seguinte** histórico limpo, varredura bloqueante ativada, revisão de todas as chaves.

**Evidência guardada:** registro de chamadas, commit, hash do arquivo.

## Checklist de validação
- [ ] Hora e origem do alerta registradas.
- [ ] Severidade com critério.
- [ ] Coordenador definido.
- [ ] Contenção sem destruir evidência.
- [ ] Comunicação com prazo e responsável.
