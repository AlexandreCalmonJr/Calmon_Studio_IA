import { useState } from 'react';
import { TasksPage } from './TasksPage';
import { ExecutionsPage } from './ExecutionsPage';
import { Tabs } from './ui';

type TasksMode = 'tasks' | 'executions';

/** Entrada única de Tarefas: a fila pedida e o histórico de execuções dos agentes. */
export function TasksStudioPage() {
  const [mode, setMode] = useState<TasksMode>('tasks');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-[#EAE6DF] bg-[#F7F5F0] px-6 pt-2">
        <h1 className="sr-only">Tarefas</h1>
        <Tabs<TasksMode>
          label="Modo de tarefas"
          value={mode}
          onChange={setMode}
          items={[
            { id: 'tasks', label: 'Tarefas' },
            { id: 'executions', label: 'Execuções' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'tasks' ? <TasksPage /> : <ExecutionsPage />}
      </div>
    </div>
  );
}
