import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type SearchOption = { value: string; label: string; /** shown on the right, e.g. the price */ note?: string; /** also found by these words */ also?: string };

/** A drop-down with a search box, for a list already on the page that is too long to scroll. */
export function SearchSelect({ value, onChange, options, placeholder = "Choose…", searchPlaceholder = "Type to search…", className, label }: {
  value: string; onChange: (v: string) => void; options: SearchOption[]; placeholder?: string; searchPlaceholder?: string; className?: string; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const chosen = options.find((o) => o.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label}
          className={cn("w-full justify-between gap-2 px-3 font-normal", className)}>
          <span className="truncate">{chosen?.label ?? placeholder}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(22rem,calc(100vw-2rem))] p-0" align="start">
        <Command filter={(v, s) => (s.toLowerCase().split(/\s+/).every((w) => v.toLowerCase().includes(w)) ? 1 : 0)}>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem key={o.value} value={`${o.label} ${o.also ?? ""}`} onSelect={() => { onChange(o.value); setOpen(false); }} className="text-sm">
                  <Check className={cn("mr-2 h-3.5 w-3.5 shrink-0", o.value === value ? "opacity-100" : "opacity-0")} />
                  <span className="min-w-0 flex-1">{o.label}</span>
                  {o.note && <span className="ml-2 shrink-0 text-xs text-muted-foreground">{o.note}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
