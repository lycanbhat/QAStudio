import { AUTHOR, openAuthorSite } from '@/lib/credit';
import { cn } from '@/lib/utils';

/** "Developed by Akshay Bhat" with a link to the author's website. */
export function Credit({ className }: { className?: string }) {
  return (
    <span className={cn('text-muted-foreground', className)}>
      Developed by{' '}
      <button
        type="button"
        className="underline-offset-2 hover:text-foreground hover:underline"
        onClick={openAuthorSite}
      >
        {AUTHOR}
      </button>
    </span>
  );
}
