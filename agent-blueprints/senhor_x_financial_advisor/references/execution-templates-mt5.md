# Referência — Templates de Engenharia de Execução (MT5 e cTrader)

> **Quando carregar:** o usuário pedir trava de risco no MT5 ou no cTrader.
> **Não carregar:** para indicadores de gráfico no TradingView (use `execution-templates-pine.md`).

## Índice
1. MetaTrader 5 (MQL5) - SenhorX_RiskGuardian.mq5
2. cTrader (C# cBot) - SenhorXRiskGuardian.cs

Estes códigos são ferramentas de **proteção mecânica de risco (anti-tilt)** e **contexto institucional + filtro de regime**, nunca robôs de promessa de lucro fácil.

---

## 1. MetaTrader 5 (MQL5) - SenhorX_RiskGuardian.mq5

Trava mecânica de stop diário, teto de lucro diário (regra de consistência), alerta automático de Modo Defesa (-2% DD) e liberação de Risco Assimétrico (+3% colchão).

```mql5
//+------------------------------------------------------------------+
//|                                      SenhorX_RiskGuardian.mq5    |
//|            Trava Mecânica de Risco, Anti-Tilt e Convexidade      |
//+------------------------------------------------------------------+
#property strict
#include <Trade\Trade.mqh>

input double MaxDailyLossPct   = 1.25;  // Stop Diário Rigido (%)
input double MaxDailyProfitPct = 2.50;  // Teto de Lucro Diário (Regra de Consistência %)
input double DefenseModeDDPct  = 2.00;  // Drawdown para ativar Modo Defesa (%)
input double HouseMoneyPct     = 3.00;  // Colchão de lucro para liberar Dinheiro da Casa (%)

CTrade trade;
double initialBalance  = 0.0;
double startDayBalance = 0.0;
double peakBalance     = 0.0;
int    lastDay         = -1;
bool   tradingLocked   = false;

int OnInit()
{
   initialBalance  = AccountInfoDouble(ACCOUNT_BALANCE);
   startDayBalance = initialBalance;
   peakBalance     = initialBalance;
   return(INIT_SUCCEEDED);
}

void CloseAllPositions()
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket > 0) trade.PositionClose(ticket);
   }
}

void OnTick()
{
   MqlDateTime dt;
   TimeCurrent(dt);

   if(dt.day != lastDay)
   {
      lastDay         = dt.day;
      startDayBalance = AccountInfoDouble(ACCOUNT_BALANCE);
      tradingLocked   = false;
   }

   double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   if(equity > peakBalance) peakBalance = equity;

   double dailyPnLPct = ((equity - startDayBalance) / startDayBalance) * 100.0;
   double totalDDPct  = ((peakBalance - equity) / peakBalance) * 100.0;
   double cushionPct  = ((equity - initialBalance) / initialBalance) * 100.0;

   if(dailyPnLPct <= -MaxDailyLossPct)
   {
      tradingLocked = true;
      CloseAllPositions();
      Comment("SENHOR X: STOP DIARIO ATINGIDO (-", DoubleToString(MaxDailyLossPct,2), "%). PLATAFORMA BLOQUEADA.");
      return;
   }

   if(dailyPnLPct >= MaxDailyProfitPct)
   {
      tradingLocked = true;
      CloseAllPositions();
      Comment("SENHOR X: TETO DE LUCRO DIARIO ATINGIDO (+", DoubleToString(MaxDailyProfitPct,2), "%). PROTEJA O GANHO.");
      return;
   }

   if(tradingLocked && PositionsTotal() > 0)
   {
      CloseAllPositions();
   }

   string status = "RISCO BASE (0.25% - 0.50%)";
   if(totalDDPct >= DefenseModeDDPct)
      status = "MODO DEFESA: CORTE O RISCO PELA METADE!";
   else if(cushionPct >= HouseMoneyPct)
      status = "DINHEIRO DA CASA ATIVO: ATE 0.75%-1.0% EM SETUP A+";

   Comment("SENHOR X GUARDIAN | Dia: ", DoubleToString(dailyPnLPct,2), "% | DD: ", DoubleToString(totalDDPct,2), "% | Colchão: ", DoubleToString(cushionPct,2), "% | ", status);
}
```

---

## 2. cTrader (C# cBot) - SenhorXRiskGuardian.cs

```csharp
using System;
using cAlgo.API;

namespace cAlgo.Robots
{
    [Robot(TimeZone = TimeZones.EasternStandardTime, AccessRights = AccessRights.None)]
    public class SenhorXRiskGuardian : Robot
    {
        [Parameter("Stop Diário Rigido (%)", DefaultValue = 1.25)]
        public double MaxDailyLossPct { get; set; }

        [Parameter("Teto de Lucro Diário (%)", DefaultValue = 2.50)]
        public double MaxDailyProfitPct { get; set; }

        [Parameter("Drawdown Modo Defesa (%)", DefaultValue = 2.00)]
        public double DefenseModeDDPct { get; set; }

        [Parameter("Colchão Dinheiro da Casa (%)", DefaultValue = 3.00)]
        public double HouseMoneyPct { get; set; }

        private double _initialBalance;
        private double _startDayBalance;
        private double _peakBalance;
        private int _lastDay = -1;
        private bool _tradingLocked = false;

        protected override void OnStart()
        {
            _initialBalance = Account.Balance;
            _startDayBalance = _initialBalance;
            _peakBalance = _initialBalance;
        }

        protected override void OnTick()
        {
            if (Server.Time.Day != _lastDay)
            {
                _lastDay = Server.Time.Day;
                _startDayBalance = Account.Balance;
                _tradingLocked = false;
            }

            if (Account.Equity > _peakBalance)
                _peakBalance = Account.Equity;

            double dailyPnLPct = ((Account.Equity - _startDayBalance) / _startDayBalance) * 100.0;
            double totalDDPct = ((_peakBalance - Account.Equity) / _peakBalance) * 100.0;
            double cushionPct = ((Account.Equity - _initialBalance) / _initialBalance) * 100.0;

            if (dailyPnLPct <= -MaxDailyLossPct)
            {
                _tradingLocked = true;
                CloseAll();
                Chart.DrawStaticText("SX_Status", "SENHOR X: STOP DIARIO ATINGIDO. OPERACOES BLOQUEADAS.", VerticalAlignment.Top, HorizontalAlignment.Left, Color.Red);
                return;
            }

            if (dailyPnLPct >= MaxDailyProfitPct)
            {
                _tradingLocked = true;
                CloseAll();
                Chart.DrawStaticText("SX_Status", "SENHOR X: TETO DE LUCRO DIARIO ATINGIDO. ENCERRE O DIA.", VerticalAlignment.Top, HorizontalAlignment.Left, Color.Gold);
                return;
            }

            if (_tradingLocked && Positions.Count > 0)
            {
                CloseAll();
            }

            string mode = "RISCO BASE (0.25% - 0.50%)";
            if (totalDDPct >= DefenseModeDDPct)
                mode = "MODO DEFESA (METADE DO LOTE)";
            else if (cushionPct >= HouseMoneyPct)
                mode = "DINHEIRO DA CASA (0.75%-1.0% SETUP A+)";

            Chart.DrawStaticText("SX_Status", $"SENHOR X GUARDIAN | Dia: {dailyPnLPct:F2}% | DD: {totalDDPct:F2}% | Colchão: {cushionPct:F2}% | {mode}", VerticalAlignment.Top, HorizontalAlignment.Left, Color.White);
        }

        private void CloseAll()
        {
            foreach (var pos in Positions)
                ClosePosition(pos);
        }
    }
}
```

---



## Checklist de validação
- [ ] Os parâmetros de stop e teto diário estão explícitos.
- [ ] O código fecha posições e bloqueia novas ordens no limite.
- [ ] O modo defesa reduz risco, não aumenta.
