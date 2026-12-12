# Referência — Templates de Engenharia de Execução (TradingView Pine Script v5)

> **Quando carregar:** o usuário pedir HUD, VWAP, ORB ou alertas no TradingView.
> **Não carregar:** para travas de conta no MT5 ou cTrader (use `execution-templates-mt5.md`).

## Índice
1. TradingView (Pine Script v5) - Senhor X ICT Context & Regime HUD
2. TradingView (Pine Script v5) - Senhor X VWAP, Desvios & Opening Range (ORB)

Cole o indicador no editor Pine, salve no gráfico e use os alertas para automatizar a rotina. O código entrega contexto e regime; não promete lucro.

## 1. TradingView (Pine Script v5) - Senhor X ICT Context & Regime HUD

Plota Killzones (Ásia, Londres, NY AM), zona proibida (NY Lunch), PDH/PDL, Midnight Open (00:00 NY), 08:30 Open e calcula em tempo real o **Regime de Volatilidade (Range Asiático / ATR Diário)** para bloquear dias Seek & Destroy.

```pinescript
//@version=5
indicator("Senhor X - ICT Context & Regime HUD (v4)", overlay=true, max_lines_count=50)

tz = "America/New_York"

inAsia    = not na(time(timeframe.period, "2000-0000", tz))
inLondon  = not na(time(timeframe.period, "0200-0500", tz))
inNYAM    = not na(time(timeframe.period, "0830-1100", tz))
inNYLunch = not na(time(timeframe.period, "1200-1330", tz))

bgcolor(inAsia    ? color.new(color.gray, 92)   : na, title="Asia Range")
bgcolor(inLondon  ? color.new(color.blue, 92)   : na, title="London Killzone")
bgcolor(inNYAM    ? color.new(color.orange, 90) : na, title="NY AM Killzone")
bgcolor(inNYLunch ? color.new(color.red, 92)    : na, title="NY Lunch (Evitar)")

// PDH / PDL e ATR(14) Diário
pdh      = request.security(syminfo.tickerid, "D", high[1], lookahead=barmerge.lookahead_on)
pdl      = request.security(syminfo.tickerid, "D", low[1],  lookahead=barmerge.lookahead_on)
dailyATR = request.security(syminfo.tickerid, "D", ta.atr(14)[1], lookahead=barmerge.lookahead_on)

plot(pdh, "PDH (BSL)", color=color.new(color.red, 20), style=plot.style_stepline, linewidth=1)
plot(pdl, "PDL (SSL)", color=color.new(color.green, 20), style=plot.style_stepline, linewidth=1)

// Calculo do Range Asiático
var float asiaHigh = na
var float asiaLow  = na

if inAsia and not inAsia[1]
    asiaHigh := high
    asiaLow  := low
else if inAsia
    asiaHigh := math.max(asiaHigh, high)
    asiaLow  := math.min(asiaLow, low)

asiaRange = not na(asiaHigh) and not na(asiaLow) ? (asiaHigh - asiaLow) : 0.0
asiaRatio = dailyATR > 0 ? (asiaRange / dailyATR) * 100.0 : 0.0

// Midnight Open (00:00 NY) e 08:30 Open
var float midnightOpen = na
var float open830      = na

if hour(time, tz) == 0 and minute(time, tz) == 0
    midnightOpen := open
if hour(time, tz) == 8 and minute(time, tz) == 30
    open830 := open

plot(midnightOpen, "Midnight Open (00:00 NY)", color=color.new(color.yellow, 20), style=plot.style_stepline)
plot(open830,      "08:30 Open (NY)",          color=color.new(color.aqua, 20),   style=plot.style_stepline)

// Painel HUD do Senhor X
var table hud = table.new(position.top_right, 2, 5, bgcolor=color.new(color.black, 20), border_color=color.orange, border_width=1)

if barstate.islast
    zoneText = inNYAM ? "NY AM (ALTA PROB.)" : inLondon ? "LONDON KZ" : inNYLunch ? "NY LUNCH (PROIBIDO)" : "FORA DE KILLZONE"
    zoneCol  = inNYAM ? color.orange : inLondon ? color.aqua : inNYLunch ? color.red : color.gray

    regimeText = asiaRatio < 15.0 ? "TRAVADO / CHOP (<15% ATR)" : asiaRatio > 60.0 ? "ESTICADO (>60% ATR)" : "FAVORAVEL (" + str.tostring(asiaRatio, "#.0") + "% ATR)"
    regimeCol  = asiaRatio < 15.0 ? color.red : asiaRatio > 60.0 ? color.yellow : color.lime

    table.cell(hud, 0, 0, "SENHOR X HUD", text_color=color.orange, text_size=size.small)
    table.cell(hud, 1, 0, zoneText, text_color=zoneCol, text_size=size.small)
    table.cell(hud, 0, 1, "1. Regime:", text_color=color.white, text_size=size.tiny)
    table.cell(hud, 1, 1, regimeText, text_color=regimeCol, text_size=size.tiny)
    table.cell(hud, 0, 2, "2. Liquidez:", text_color=color.white, text_size=size.tiny)
    table.cell(hud, 1, 2, "Varreu PDH/PDL/Sessão?", text_color=color.silver, text_size=size.tiny)
    table.cell(hud, 0, 3, "3. Gatilho:", text_color=color.white, text_size=size.tiny)
    table.cell(hud, 1, 3, "MSS + Displacement + FVG", text_color=color.silver, text_size=size.tiny)
    table.cell(hud, 0, 4, "4. Risco:", text_color=color.white, text_size=size.tiny)
    table.cell(hud, 1, 4, "0.25%-0.50% | Min 1:2", text_color=color.lime, text_size=size.tiny)
```

---

## 2. TradingView (Pine Script v5) - Senhor X VWAP, Desvios & Opening Range (ORB)

Indicador multi-mercado (Futuros, Ações e Cripto) com VWAP Diária, Bandas de Desvio Padrão ($\pm 1\sigma$ e $\pm 2\sigma$), Opening Range (ORB 30m) e alertas prontos para automação via Webhook.

```pinescript
//@version=5
indicator("Senhor X - VWAP + Desvios + ORB", overlay=true)

tz      = input.string("America/New_York", "Fuso Horário da Sessão")
orbSess = input.session("0930-1000", "Janela Opening Range (ORB)")

// VWAP Diária e Desvios Padrão
[vwapVal, upper1, lower1] = ta.vwap(hlc3, timeframe.change("D"), 1.0)
[_,       upper2, lower2] = ta.vwap(hlc3, timeframe.change("D"), 2.0)

plot(vwapVal, "VWAP Diária", color=color.orange, linewidth=2)
plot(upper1,  "+1 Desvio",   color=color.new(color.aqua, 40))
plot(lower1,  "-1 Desvio",   color=color.new(color.aqua, 40))
plot(upper2,  "+2 Desvios",  color=color.new(color.red, 30))
plot(lower2,  "-2 Desvios",  color=color.new(color.green, 30))

// Opening Range (ORB)
inORB = not na(time(timeframe.period, orbSess, tz))
var float orbHigh = na
var float orbLow  = na

if inORB and not inORB[1]
    orbHigh := high
    orbLow  := low
else if inORB
    orbHigh := math.max(orbHigh, high)
    orbLow  := math.min(orbLow, low)

plot(not inORB ? orbHigh : na, "ORB High", color=color.new(color.yellow, 10), style=plot.style_stepline)
plot(not inORB ? orbLow  : na, "ORB Low",  color=color.new(color.yellow, 10), style=plot.style_stepline)

// Alertas para Automação (Webhook)
alertcondition(ta.crossover(close, orbHigh),  "ORB Breakout Alta",  "Senhor X Alerta: Rompimento de Alta do Opening Range!")
alertcondition(ta.crossunder(close, orbLow),  "ORB Breakout Baixa", "Senhor X Alerta: Rompimento de Baixa do Opening Range!")
alertcondition(ta.cross(close, vwapVal),      "Toque na VWAP",      "Senhor X Alerta: Preco testando a VWAP Diária!")
```



## Checklist de validação
- [ ] O indicador compila na versão 5 do Pine.
- [ ] O regime usa ATR diário e range asiático.
- [ ] Os alertas têm nome e mensagem prontos para webhook.
