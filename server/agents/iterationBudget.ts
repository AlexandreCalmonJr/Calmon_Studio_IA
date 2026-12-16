/**
 * Orçamento de iterações/delegações para orquestrações agênticas.
 *
 * Inspirado em Hermes/OpenBot/Claude Code:
 *  - limita o número total de passos por execução;
 *  - limita a profundidade de handoffs (A → B → A);
 *  - emite avisos estruturais de convergência a ~70% e ~90% do orçamento.
 */

export interface IterationBudgetOptions {
  maxSteps?: number;
  maxDelegationDepth?: number;
  /**
   * Teto de tokens ESTIMADOS por execução (~4 caracteres/token). 0/ausente
   * desativa. É uma estimativa: o provedor não informa o total antes da
   * chamada. Quando esgotado, bloqueia novas ferramentas/delegações, mas
   * nunca a resposta final já em andamento.
   */
  maxTokens?: number;
  warnAt?: number[];
}

export interface IterationBudgetSnapshot {
  used: number;
  max: number;
  remaining: number;
  usagePercent: number;
  delegationDepth: number;
  maxDelegationDepth: number;
  exhausted: boolean;
  tokensUsed: number;
  maxTokens: number;
  tokenUsagePercent: number;
  tokenExhausted: boolean;
}

const DEFAULT_WARN_AT = [0.7, 0.9];

export class IterationBudget {
  private readonly maxSteps: number;
  private readonly maxDelegationDepth: number;
  private readonly maxTokens: number;
  private readonly warnAt: number[];
  private used = 0;
  private depth = 0;
  private tokensUsed = 0;
  private emittedWarnings = 0;
  private emittedTokenWarnings = 0;

  constructor(options: IterationBudgetOptions = {}) {
    this.maxSteps = Math.max(1, Math.floor(Number(options.maxSteps ?? 12)));
    this.maxDelegationDepth = Math.max(0, Math.floor(Number(options.maxDelegationDepth ?? 2)));
    this.maxTokens = Math.max(0, Math.floor(Number(options.maxTokens ?? 0)));
    this.warnAt = Array.isArray(options.warnAt) && options.warnAt.length ? options.warnAt : DEFAULT_WARN_AT;
  }

  public get stepsUsed(): number {
    return this.used;
  }

  public get remaining(): number {
    return Math.max(0, this.maxSteps - this.used);
  }

  public get exhausted(): boolean {
    return this.used >= this.maxSteps;
  }

  public usageRatio(): number {
    return Math.min(1, this.used / this.maxSteps);
  }

  /** Consome passos; retorna false se o orçamento já acabou. */
  public consume(count = 1): boolean {
    const amount = Math.max(0, Math.floor(Number(count) || 0));
    if (this.used + amount > this.maxSteps) {
      this.used = this.maxSteps;
      return false;
    }
    this.used += amount;
    return true;
  }

  public tryConsume(count = 1): boolean {
    return this.consume(count);
  }

  public get tokensExhausted(): boolean {
    return this.maxTokens > 0 && this.tokensUsed >= this.maxTokens;
  }

  public tokenUsageRatio(): number {
    return this.maxTokens > 0 ? Math.min(1, this.tokensUsed / this.maxTokens) : 0;
  }

  /**
   * Consome tokens estimados; retorna false se o teto foi atingido.
   * `false` significa "orçamento esgotado": não abra novas ferramentas nem
   * delegações; a resposta final continua permitida.
   */
  public consumeTokens(count: number): boolean {
    if (this.maxTokens <= 0) return true;
    const amount = Math.max(0, Math.floor(Number(count) || 0));
    if (this.tokensUsed + amount > this.maxTokens) {
      this.tokensUsed = this.maxTokens;
      return false;
    }
    this.tokensUsed += amount;
    return true;
  }

  /** Confirma que um handoff ainda é permitido e incrementa a profundidade. */
  public enterDelegation(): boolean {
    if (this.exhausted || this.tokensExhausted || this.depth >= this.maxDelegationDepth) return false;
    if (!this.consume(1)) return false;
    this.depth += 1;
    return true;
  }

  public exitDelegation(): void {
    this.depth = Math.max(0, this.depth - 1);
  }

  /**
   * Textos de convergência ainda não emitidos nos limiares configurados.
   * Cada limiar é emitido uma única vez por execução.
   */
  public warnings(): string[] {
    const ratio = this.usageRatio();
    const out: string[] = [];
    while (this.emittedWarnings < this.warnAt.length) {
      const threshold = this.warnAt[this.emittedWarnings];
      if (ratio < threshold) break;
      const percent = Math.round(threshold * 100);
      out.push(
        `AVISO DE CONVERGÊNCIA (${percent}% do orçamento): priorize concluir a tarefa atual, ` +
          'evite novas investigações exploratórias e entregue a melhor resposta possível com as evidências já obtidas.'
      );
      this.emittedWarnings += 1;
    }
    if (this.exhausted && this.emittedWarnings === this.warnAt.length) {
      out.push(
        'ORÇAMENTO ESGOTADO: não inicie novos passos ou delegações. Sintetize imediatamente o resultado final e declare o que ficou pendente.'
      );
    }
    if (this.maxTokens > 0) {
      const tokenRatio = this.tokenUsageRatio();
      while (this.emittedTokenWarnings < this.warnAt.length) {
        const threshold = this.warnAt[this.emittedTokenWarnings];
        if (tokenRatio < threshold) break;
        const percent = Math.round(threshold * 100);
        out.push(
          `AVISO DE TOKENS (${percent}% do teto estimado): respostas longas estão consumindo o orçamento; ` +
            'seja mais conciso, evite repetir contexto já fornecido e priorize a entrega final.'
        );
        this.emittedTokenWarnings += 1;
      }
      if (this.tokensExhausted && this.emittedTokenWarnings === this.warnAt.length) {
        out.push(
          'TETO DE TOKENS ESTIMADO ESGOTADO: encerre a resposta agora, sem novas chamadas de ferramentas ou delegações.'
        );
      }
    }
    return out;
  }

  public snapshot(): IterationBudgetSnapshot {
    return {
      used: this.used,
      max: this.maxSteps,
      remaining: this.remaining,
      usagePercent: Math.round(this.usageRatio() * 100),
      delegationDepth: this.depth,
      maxDelegationDepth: this.maxDelegationDepth,
      exhausted: this.exhausted,
      tokensUsed: this.tokensUsed,
      maxTokens: this.maxTokens,
      tokenUsagePercent: Math.round(this.tokenUsageRatio() * 100),
      tokenExhausted: this.tokensExhausted,
    };
  }
}
