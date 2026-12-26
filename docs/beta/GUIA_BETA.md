# Calmon Studio — guia do beta

> Versão do guia: 1.0 · Beta fechado · **Windows primeiro**, uso local.
> Obrigado por testar! O objetivo deste beta é simples: você instalar sozinho, usar por alguns minutos e me dizer o que quebrou.

---

## 1. Antes de instalar

**Recomendado neste beta**
- Windows 10 ou 11, 64 bits.
- Microsoft Edge WebView2 (o Windows 11 já traz; no Windows 10 pode ser necessário instalar o runtime gratuito da Microsoft).
- Se for usar modelos locais, um computador com folga de RAM/GPU para o modelo escolhido. Modelos por API não exigem hardware forte.

**Ainda não recomendado**
- Linux e macOS: os instaladores existem, mas dependem do Python do sistema e ainda não passaram pelo mesmo crivo do Windows.
- Celular: o produto é desktop; não existe app mobile.

> Você vai precisar de uma **chave de provedor de IA** (OpenAI, Gemini, etc.) ou de um **modelo local** rodando (por exemplo Ollama). O app não vem com créditos nem com chave pronta.

---

## 2. Instalar

1. Receba o instalador `.exe` (NSIS) ou `.msi` combinado com o Alexandre.
2. (Opcional) confira o SHA-256 que ele enviou. No Prompt de Comando:
   ```
   certutil -hashfile "Calmon-Studio_3.2.0_x64-setup.exe" SHA256
   ```
3. Execute o instalador e siga o assistente.
4. **Aviso do Windows (SmartScreen):** o instalador ainda não é assinado digitalmente. Clique em **Mais informações → Executar assim mesmo**. Isso é esperado neste beta.
5. Abra o **Calmon Studio** pelo menu Iniciar.

Se o antivírus reclamar, coloque a pasta do app na exceção **somente** se confiar na origem do instalador.

---

## 3. Primeiro uso (5 minutos)

1. Passe pelo assistente de configuração inicial.
2. Se ele pedir uma senha de segurança local, crie uma forte e guarde-a. Ela protege os seus dados nesta máquina.
3. Configure o modelo:
   - **Com chave de provedor:** Configurações → **Chaves & Provedores** → adicione a sua chave.
   - **Modelo local:** Configurações → **Hardware & Modelos**, com o Ollama já rodando na máquina.
4. Volte ao **AI Studio** e mande um "Olá".
5. Se a resposta vier, você já passou do ponto mais importante do beta.

> O modo local significa que os dados ficam na sua máquina. Ele **não** significa offline: se você usar um provedor externo, o texto do prompt é enviado para ele. Para ficar 100% offline, use um modelo local.

---

## 4. Onde ficam os dados e como fazer backup

No Windows, os dados do app ficam em:

```
%APPDATA%\com.calmonstudio.hub
```

Lá estão o banco SQLite (`.calmon-brain\brain.db`), configurações e segredos de runtime.

**Antes de atualizar ou desinstalar:**
1. Feche o app.
2. Copie a pasta inteira para outro lugar.
3. Ou use Configurações → **Armazenamento & Backups** → criar backup.

**Nunca compartilhe essa pasta** com outra pessoa: ela contém as suas chaves e o seu histórico.

---

## 5. Atualizar

Ainda **não há atualização automática** neste beta.
- Descarregue o novo instalador e instale por cima.
- Faça backup antes (seção 4).
- A versão aparece em Configurações → **Sobre & Atualizações**.

---

## 6. O que testar

Use o arquivo `GATE_BETA.md` (20 casos curtos). A ideia é:
1. Abrir o app.
2. Entrar e configurar o modelo.
3. Conversar.
4. Criar um projeto e salvar um arquivo.
5. Aprovar uma ação.
6. Enviar um documento.
7. Ver tema, chave e backup.
8. Fechar e abrir de novo para ver se os dados voltaram.

Se você só tiver 15 minutos, faça os itens 1, 3 e 8.

---

## 7. Limitações conhecidas

- Instalador **sem assinatura** (SmartScreen no Windows, Gatekeeper no macOS).
- **Sem auto-update**.
- Sem mobile: é um produto desktop.
- Algumas telas dependem de provedor externo ou de um modelo local configurado.
- O **Modo Live** precisa de microfone e permissão do sistema; use headset.
- Beta pode perder dados: **faça backup** e não use para informação sensível.
- Linux/macOS ainda dependem do Python do sistema.

---

## 8. Se algo der errado

| Sintoma | O que tentar |
|---|---|
| O app não abre | Verifique WebView2, reinicie, tente abrir como administrador uma vez |
| "Backend indisponível" | Feche outros programas que usem as portas 3000/3001/8001 e reabra |
| O modelo não responde | Confira a chave em Chaves & Provedores ou se o Ollama está rodando |
| Microfone não funciona | Configurações do Windows → Privacidade → Microfone; escolha o dispositivo |
| Lento demais | Modelo local grande demais: tente um menor ou um provedor por API |

**Como reportar:** preencha o `TEMPLATE_FEEDBACK.md` e envie no canal combinado. Inclua sempre:
- versão do app (Sobre & Atualizações);
- versão do Windows;
- o que você fez, o que esperava e o que aconteceu;
- print/vídeo e a mensagem exata.

Não envie senhas, chaves de API nem documentos pessoais.

---

## 9. Obrigado

Regras do beta:
1. Use com dados de teste.
2. Faça backup antes de atualizar.
3. Se travou, feche, reabra e me diga onde travou.
4. Se achar algo importante perdido, avise na hora.
