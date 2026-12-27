import {
  Alert,
  Button,
  Checkbox,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import {
  InventoryProject,
  StockBalanceRecord,
  inventoryApi,
} from '../api/inventory';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { stockBalanceLabels } from './stock-screen-labels';

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function StockBalancePanel() {
  const t = stockBalanceLabels[useContext(MonetaryLocaleContext)];
  const [projects, setProjects] = useState<InventoryProject[]>([]);
  const [rows, setRows] = useState<StockBalanceRecord[]>([]);
  const [projectId, setProjectId] = useState('');
  const [search, setSearch] = useState('');
  const [includeInactiveWarehouses, setIncludeInactiveWarehouses] = useState(false);
  const [includeZero, setIncludeZero] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const requestGeneration = useRef(0);

  const load = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError(null);
    try {
      const response = await inventoryApi.stockBalances({
        ...(projectId ? { projectId } : {}),
        ...(search ? { search } : {}),
        includeInactiveWarehouses,
        includeZero,
      });
      if (generation === requestGeneration.current) {
        setRows(response.data);
      }
    } catch (caught) {
      if (generation === requestGeneration.current) {
        setError(caught);
      }
    } finally {
      if (generation === requestGeneration.current) {
        setLoading(false);
      }
    }
  }, [projectId, search, includeInactiveWarehouses, includeZero]);

  useEffect(() => {
    void inventoryApi.stockProjects()
      .then((response) => setProjects(response.data))
      .catch((caught) => setError(caught));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems={{ md: 'center' }}>
        <TextField
          select
          label={t.project}
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
          sx={{ minWidth: 240 }}
        >
          <MenuItem value="">{t.allProjects}</MenuItem>
          {projects.map((project) => (
            <MenuItem key={project.id} value={project.id}>
              {project.projectCode} — {project.projectName}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          label={t.search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          inputProps={{ maxLength: 120 }}
          sx={{ minWidth: 280 }}
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={includeInactiveWarehouses}
              onChange={(event) => setIncludeInactiveWarehouses(event.target.checked)}
            />
          }
          label={t.archivedWarehouses}
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={includeZero}
              onChange={(event) => setIncludeZero(event.target.checked)}
            />
          }
          label={t.zeroBalances}
        />
        <Button variant="outlined" onClick={() => void load()} disabled={loading}>
          {t.refresh}
        </Button>
      </Stack>

      <Typography variant="body2" color="text.secondary">
        {t.basis}
      </Typography>

      {error ? <Alert severity="error">{message(error, t.loadError)}</Alert> : null}
      {!loading && rows.length === 0 ? (
        <Alert severity="info">{t.empty}</Alert>
      ) : null}

      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t.warehouse}</TableCell>
              <TableCell>{t.context}</TableCell>
              <TableCell>{t.project}</TableCell>
              <TableCell>{t.material}</TableCell>
              <TableCell>{t.uom}</TableCell>
              <TableCell align="right">{t.onHand}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={[
                  row.warehouseId,
                  row.materialId,
                  row.projectId ?? 'unallocated',
                  row.uomId,
                ].join(':')}
              >
                <TableCell>
                  {row.warehouseCode} — {row.warehouseName}
                  {!row.warehouseIsActive ? ` (${t.archived})` : ''}
                </TableCell>
                <TableCell>
                  {row.isSiteWarehouse ? t.site : t.general}
                  {row.warehouseProjectCode
                    ? ` — ${row.warehouseProjectCode} ${row.warehouseProjectName ?? ''}`
                    : ''}
                </TableCell>
                <TableCell>
                  {row.projectCode
                    ? `${row.projectCode} — ${row.projectName ?? ''}`
                    : t.unallocated}
                </TableCell>
                <TableCell>{row.materialCode} — {row.materialName}</TableCell>
                <TableCell>{row.uomCode}</TableCell>
                <TableCell align="right">{row.quantity}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Stack>
  );
}
