import * as React from 'react';
import { DropdownMenu as M, Popover as P } from 'radix-ui';
import { cn } from '@/lib/utils';

export const Menu = M.Root;
export const MenuTrigger = M.Trigger;

export function MenuContent({ className, ...props }: React.ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content
        sideOffset={4}
        align="start"
        className={cn(
          'z-50 min-w-44 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md',
          className,
        )}
        {...props}
      />
    </M.Portal>
  );
}

export function MenuItem({ className, ...props }: React.ComponentProps<typeof M.Item>) {
  return (
    <M.Item
      className={cn(
        'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent [&_svg]:size-3.5',
        className,
      )}
      {...props}
    />
  );
}

export function MenuSeparator() {
  return <M.Separator className="-mx-1 my-1 h-px bg-border" />;
}

export function MenuLabel({ className, ...props }: React.ComponentProps<typeof M.Label>) {
  return (
    <M.Label className={cn('px-2 py-1 text-[11px] text-muted-foreground', className)} {...props} />
  );
}

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;

export function PopoverContent({ className, ...props }: React.ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content
        sideOffset={4}
        align="start"
        className={cn(
          'z-50 w-72 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md',
          className,
        )}
        {...props}
      />
    </P.Portal>
  );
}
