import {
  Ban,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleSlash,
  Loader2,
  OctagonX,
  XCircle,
} from 'lucide-react';
import type { Status } from '@/ipc/bindings';
import type { StepState } from './runModel';
import { cn } from '@/lib/utils';
import { STATUS_TEXT } from './statusStyle';

export function StatusIcon({
  status,
  className,
}: {
  status: Status | StepState;
  className?: string;
}) {
  const cls = cn('size-3.5 shrink-0', STATUS_TEXT[status], className);
  switch (status) {
    case 'passed':
      return <CheckCircle2 className={cls} aria-label="passed" />;
    case 'failed':
      return <XCircle className={cls} aria-label="failed" />;
    case 'error':
      return <OctagonX className={cls} aria-label="error" />;
    case 'running':
      return <Loader2 className={cn(cls, 'animate-spin')} aria-label="running" />;
    case 'stopped':
    case 'interrupted':
      return <Ban className={cls} aria-label={status} />;
    case 'skipped':
      return <CircleSlash className={cls} aria-label="skipped" />;
    case 'queued':
      return <CircleDashed className={cls} aria-label="queued" />;
    default:
      return <Circle className={cls} aria-label="pending" />;
  }
}
