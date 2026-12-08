import { TextField } from '@mui/material';

/** "Dari" / "Sampai" day pickers (YYYY-MM-DD, empty = no limit); the API counts days in WIB with "Sampai" inclusive. */
export function DateRangeFields({ from, to, onChange }: { from: string; to: string; onChange: (range: { from: string; to: string }) => void }) {
  return (
    <>
      <TextField
        size="small"
        type="date"
        label="Dari"
        value={from}
        onChange={(e) => onChange({ from: e.target.value, to })}
        InputLabelProps={{ shrink: true }}
        inputProps={{ max: to || undefined }}
        sx={{ width: 160 }}
      />
      <TextField
        size="small"
        type="date"
        label="Sampai"
        value={to}
        onChange={(e) => onChange({ from, to: e.target.value })}
        InputLabelProps={{ shrink: true }}
        inputProps={{ min: from || undefined }}
        sx={{ width: 160 }}
      />
    </>
  );
}
