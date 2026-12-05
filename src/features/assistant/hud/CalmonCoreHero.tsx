import React from 'react';
import { ArrowUp, Bot, MessageSquare, Mic, Sparkles } from 'lucide-react';
import { Button, Card, CardBody, StatusIndicator, type BadgeTone } from '../../../components/ui';
import { CalmonSlimeSvg } from '../mascot/CalmonSlimeSvg';
import type { CalmonAvatarConfig } from '../../../services/assistant/core/calmonAvatarEngine';
import type { CalmonCoreVisualState, CalmonStateSnapshot } from '../../../services/assistant/core/calmonStateMachine';

export interface CalmonStarterPrompt {
  label: string;
  prompt: string;
}

export interface CalmonCoreHeroProps {
  assistantName: string;
  headline: string;
  snapshot: CalmonStateSnapshot;
  avatarConfig?: CalmonAvatarConfig;
  quickPrompt: string;
  onQuickPromptChange: (value: string) => void;
  onSubmitPrompt: (promptText?: string) => void;
  starterPrompts: CalmonStarterPrompt[];
  onOpenChat?: () => void;
  onOpenVoice?: () => void;
  onOpenCustomizer?: () => void;
}

const STATE_TONE_MAP: Record<CalmonCoreVisualState, BadgeTone> = {
  IDLE: 'accent',
  LISTENING: 'info',
  THINKING: 'info',
  WORKING: 'warning',
  SPEAKING: 'accent',
  SUCCESS: 'success',
  ERROR: 'danger',
  SLEEPING: 'neutral',
};

/**
 * Área central protagonista do Calmon Core no Dashboard.
 */
export const CalmonCoreHero: React.FC<CalmonCoreHeroProps> = ({
  assistantName,
  headline,
  snapshot,
  avatarConfig,
  quickPrompt,
  onQuickPromptChange,
  onSubmitPrompt,
  starterPrompts,
  onOpenChat,
  onOpenVoice,
  onOpenCustomizer,
}) => {
  const tone = STATE_TONE_MAP[snapshot.state] || 'neutral';

  return (
    <Card className="calmon-core-hero" aria-label="Área central do Calmon Core">
      <CardBody className="calmon-core-hero__body">
        <div className="calmon-core-hero__mascot-col">
          <CalmonSlimeSvg
            state={snapshot.state}
            avatarConfig={avatarConfig}
            size={136}
            label={`${assistantName} (${snapshot.statusLabel})`}
          />
          {onOpenCustomizer && (
            <Button variant="ghost" size="sm" onClick={onOpenCustomizer}>
              <Sparkles size={13} aria-hidden="true" />
              Personalizar Slime
            </Button>
          )}
        </div>

        <div className="calmon-core-hero__content">
          <div className="calmon-core-hero__meta">
            <span className="calmon-core-hero__eyebrow">CALMON CORE</span>
            <StatusIndicator tone={tone} label={snapshot.statusLabel} />
            {snapshot.activeAgentName && (
              <span className="ds-badge ds-badge--neutral">
                <Bot size={12} aria-hidden="true" />
                {snapshot.activeAgentName}
              </span>
            )}
          </div>

          <div className="calmon-core-hero__heading">
            <h2 className="calmon-core-hero__title">{headline}</h2>
            <p className="calmon-core-hero__speech" aria-live="polite">
              {snapshot.activityText}
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSubmitPrompt();
            }}
            className="calmon-core-hero__composer"
          >
            <input
              type="text"
              value={quickPrompt}
              onChange={(e) => onQuickPromptChange(e.target.value)}
              placeholder={`Converse com ${assistantName} ou peça uma tarefa…`}
              aria-label={`Enviar mensagem para ${assistantName}`}
              className="calmon-core-hero__input"
            />
            <div className="calmon-core-hero__actions">
              {onOpenVoice && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onOpenVoice}
                  aria-label="Abrir modo de voz"
                  title="Conversar por voz"
                >
                  <Mic size={15} aria-hidden="true" />
                </Button>
              )}
              {onOpenChat && (
                <Button variant="secondary" size="sm" onClick={onOpenChat}>
                  <MessageSquare size={14} aria-hidden="true" />
                  <span>Conversas</span>
                </Button>
              )}
              <Button type="submit" variant="primary" size="sm">
                <span>Enviar</span>
                <ArrowUp size={14} aria-hidden="true" />
              </Button>
            </div>
          </form>

          <div className="calmon-core-hero__chips">
            {starterPrompts.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onSubmitPrompt(item.prompt)}
                className="calmon-core-hero__chip"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </CardBody>
    </Card>
  );
};

