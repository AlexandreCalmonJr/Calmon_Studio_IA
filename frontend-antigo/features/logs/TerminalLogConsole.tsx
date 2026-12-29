import React, { useRef, useEffect, useMemo } from 'react';
import { Terminal, ArrowDown } from 'lucide-react';
import { filterServerLogs, type ServerLogRecord } from '../../services/system/logExportEngine';
import { Button, EmptyState, SearchField, Segmented } from '../../components/ui';
import { Section, Toolbar } from '../../components/ui/layout';
import styles from './TerminalLogConsole.module.css';

interface TerminalLogConsoleProps {
  logs: ServerLogRecord[];
  levelFilter: string;
  setLevelFilter: (level: string) => void;
  searchFilter: string;
  setSearchFilter: (search: string) => void;
  autoScroll: boolean;
  setAutoScroll: (scroll: boolean) => void;
}

const LEVEL_OPTIONS = ['ALL', 'INFO', 'WARNING', 'ERROR'].map((level) => ({
  id: level,
  label: level === 'ALL' ? 'Todos' : level,
}));

export const TerminalLogConsole: React.FC<TerminalLogConsoleProps> = ({
  logs,
  levelFilter,
  setLevelFilter,
  searchFilter,
  setSearchFilter,
  autoScroll,
  setAutoScroll,
}) => {
  const terminalEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoScroll && terminalEndRef.current) {
      terminalEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScroll]);

  const filteredLogs = useMemo(
    () => filterServerLogs(logs, levelFilter, searchFilter),
    [logs, levelFilter, searchFilter],
  );

  return (
    <Section
      panel
      className={styles.console}
      bodyClassName={styles.consoleBody}
      icon={<Terminal size={15} aria-hidden />}
      title="Consola do Servidor"
      subtitle={`${filteredLogs.length} eventos visíveis`}
      actions={
        <Toolbar label="Filtros e ferramentas do terminal">
          <Segmented
            aria-label="Filtrar por nível de log"
            size="sm"
            value={levelFilter}
            onChange={setLevelFilter}
            options={LEVEL_OPTIONS}
          />

          <SearchField
            placeholder="Filtrar logs..."
            aria-label="Filtrar logs por texto"
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
            onClear={() => setSearchFilter('')}
            containerClassName={styles.search}
            className={styles.searchInput}
          />

          <Button
            type="button"
            onClick={() => setAutoScroll(!autoScroll)}
            variant={autoScroll ? 'success' : 'ghost'}
            size="xs"
            aria-pressed={autoScroll}
            title="Rolar automaticamente para a mensagem mais recente"
          >
            <ArrowDown size={12} aria-hidden />
            <span>Auto-Scroll</span>
          </Button>
        </Toolbar>
      }
    >
      <div
        role="region"
        className={styles.logRegion}
        tabIndex={0}
        aria-label="Registros do servidor"
      >
        {filteredLogs.length === 0 ? (
          <EmptyState
            compact
            title="Nenhum registro"
            description="Nenhum registro encontrado para os filtros selecionados."
          />
        ) : (
          filteredLogs.map((log) => (
            <div key={log.id} className={styles.logLine}>
              <span className={styles.logTime}>
                [{(log.timestamp || '').slice(11, 19) || log.timestamp}]
              </span>
              <span className={styles.logLevel} data-level={(log.level || '').toUpperCase()}>
                [{log.level}]
              </span>
              <span className={styles.logLogger} title={log.logger}>
                [{log.logger}]:
              </span>
              <span className={styles.logMessage}>{log.message}</span>
            </div>
          ))
        )}
        <div ref={terminalEndRef} />
      </div>
    </Section>
  );
};
