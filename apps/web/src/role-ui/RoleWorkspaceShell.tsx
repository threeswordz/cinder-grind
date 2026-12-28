import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert, AppBar, Box, Button, Card, CardContent, Chip, CircularProgress, Container,
  Divider, Drawer, FormControl, InputLabel, List, ListItemButton,
  ListItemText, MenuItem, Select, Stack, Toolbar, Typography, useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { CurrentUser } from '../api/auth';
import { procurementApi } from '../api/procurement';
import { projectsApi } from '../api/projects';
import { labels, translate, type Locale } from './role-workspace-i18n';
import { dismissMobileNavigation } from './mobile-menu-keyboard';
import { MonetaryLocaleContext, MonetaryPolicyNotice } from './monetary-presentation';
import {
  visibleNavigationKeys, mayReadMyPurchaseRequests, selectedAccessibleProject,
  isAccessibleProject, ownEditablePurchaseRequests, verifiedPurchaseRequestLink,
  effectiveUiQueryScope, projectContextQueryKey, myPurchaseRequestsQueryKey,
  clearRoleWorkspaceQueries, isRoleWorkspaceQueryReady,
} from './role-workspace-policy';

export type SourceSection = {
  key: string;
  label: string;
  content: ReactNode;
};

type Screen = 'home' | 'work' | 'module';
type ProjectOption = { id: string; label: string };

const groups = [
  { key: 'projectsGroup', keys: ['projects', 'wbs', 'scheduling', 'site-execution', 'equipment', 'project-engineer', 'documents'] },
  { key: 'procurementGroup', keys: ['purchase-requests', 'sourcing', 'purchase-orders', 'inventory', 'procurement-report'] },
  { key: 'commercialGroup', keys: ['budget', 'subcontracts', 'cost-control', 'finance', 'invoice-holds', 'customer-receipts', 'other-income', 'borrowing', 'emergency-spending', 'tax-reports', 'accountant-file', 'client-finance', 'payments', 'payment-calendar', 'bank-reconciliation', 'supplier-deposits', 'instalment-plans', 'reimbursements', 'petty-cash', 'retention', 'finance-reports'] },
  { key: 'managementGroup', keys: ['management'] },
  { key: 'hrGroup', keys: ['hr', 'leave-requests', 'payroll'] },
  { key: 'adminGroup', keys: ['master-data', 'company', 'users', 'roles', 'approvals', 'statuses', 'numbering', 'system'] },
] as const;

export function RoleWorkspaceShell({
  user, sections, activeKey, onSelect, onOpenPr, onLogout, logoutPending, alerts,
}: {
  user: CurrentUser;
  sections: SourceSection[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  onOpenPr: (projectId: string, requestId: string) => void;
  onLogout: () => void;
  logoutPending: boolean;
  alerts?: (openModule: (key: string) => void) => ReactNode;
}) {
  const [locale, setLocale] = useState<Locale>('en');
  const [showAllModules, setShowAllModules] = useState(false);
  const [screen, setScreen] = useState<Screen>('home');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [readyQueryScope, setReadyQueryScope] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const navigationRef = useRef<HTMLElement | null>(null);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const t = (key: string, fallback: string) => translate(locale, key, fallback);

  // The temporary MUI Drawer traps focus and restores it to its opener on close.
  // Explicitly enter the first visible control when the mobile drawer opens.
  useEffect(() => {
    if (isMobile && mobileMenu) {
      navigationRef.current?.querySelector<HTMLElement>('button, [role="button"]')?.focus();
    }
  }, [isMobile, mobileMenu]);
  const sectionByKey = useMemo(() => new Map(sections.map((item) => [item.key, item])), [sections]);
  const sourceKeys = useMemo(() => sections.map((item) => item.key), [sections]);
  const canReadPr = mayReadMyPurchaseRequests(user.permissions, sourceKeys);
  const projectSource = canReadPr ? 'procurement' : user.permissions.includes('projects.project.view') ? 'projects' : 'none';
  const queryScope = effectiveUiQueryScope(user.id, user.companyId, user.permissions);
  const activeQueryScope = JSON.stringify([queryScope, projectSource]);
  const queriesReady = isRoleWorkspaceQueryReady(readyQueryScope, activeQueryScope);

  // Do not show a cached result on a new or returning authenticated scope.
  // Rendering stays gated until previous V1.1 Project/PR cache entries are gone.
  useEffect(() => {
    clearRoleWorkspaceQueries(queryClient);
    setSelectedProjectId('');
    setShowAllModules(false);
    setReadyQueryScope(activeQueryScope);
  }, [queryClient, activeQueryScope]);

  const projectQuery = useQuery({
    queryKey: projectContextQueryKey(queryScope, projectSource),
    queryFn: async (): Promise<ProjectOption[]> => {
      if (projectSource === 'procurement') {
        const result = await procurementApi.projects();
        return result.data.map((p) => ({ id: p.id, label: p.projectCode + ' — ' + p.projectName }));
      }
      const result = await projectsApi.list('', 'true');
      return result.data.map((p) => ({ id: p.id, label: p.projectCode + ' — ' + p.projectName }));
    },
    enabled: queriesReady && projectSource !== 'none',
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });

  const projects = queriesReady && projectQuery.isSuccess && !projectQuery.isFetching ? projectQuery.data ?? [] : [];
  useEffect(() => {
    if (!queriesReady) {
      setSelectedProjectId('');
      return;
    }
    // A background refetch must not erase the user's still-authorized choice.
    // Current rows remain hidden until an authoritative source refresh succeeds.
    if (!projectQuery.isSuccess || projectQuery.isFetching) return;
    setSelectedProjectId((current) => selectedAccessibleProject(current, projects));
  }, [queriesReady, projectQuery.isSuccess, projectQuery.isFetching, projectQuery.data, user.id, user.companyId]);

  const prQuery = useQuery({
    queryKey: myPurchaseRequestsQueryKey(queryScope, selectedProjectId),
    queryFn: () => procurementApi.requests(selectedProjectId),
    enabled: queriesReady && screen === 'work' && canReadPr && Boolean(selectedProjectId) &&
      projectQuery.isSuccess && !projectQuery.isFetching &&
      isAccessibleProject(selectedProjectId, projects),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const myEditableRequests = ownEditablePurchaseRequests(
    queriesReady && !prQuery.isFetching ? prQuery.data?.data ?? [] : [],
    user.id, user.companyId, selectedProjectId, projects,
  );

  const openSection = (key: string) => {
    if (!sectionByKey.has(key)) return;
    onSelect(key);
    setScreen('module');
    setMobileMenu(false);
  };
  const openPr = (requestId: string) => {
    const link = verifiedPurchaseRequestLink(requestId, selectedProjectId, projects, myEditableRequests);
    if (!queriesReady || prQuery.isFetching || !canReadPr || !link) return;
    onOpenPr(link.projectId, link.requestId);
    setScreen('module');
    setMobileMenu(false);
  };
  const selectScreen = (next: Screen) => {
    setScreen(next);
    setMobileMenu(false);
  };
  const activeSection = activeKey ? sectionByKey.get(activeKey) : undefined;
  const navButton = (key: 'home' | 'work', view: Screen) => (
    <ListItemButton selected={screen === view} aria-current={screen === view ? 'page' : undefined} onClick={() => selectScreen(view)} key={key}>
      <ListItemText primary={<span lang={locale}>{t(key, key)}</span>} sx={{ minWidth: 0, overflowWrap: 'anywhere' }} />
    </ListItemButton>
  );

  const navigation = (
    <Box component="nav" id="v11-primary-navigation" ref={navigationRef}
      aria-label={t('primaryNavigation', 'Main navigation')}
      onKeyDownCapture={(event) => dismissMobileNavigation(
        event, isMobile, mobileMenu, () => setMobileMenu(false),
      )}
      sx={{ overflowY: 'auto', overflowX: 'hidden', py: 1, height: '100%' }}>
      {isMobile && <Box sx={{ display: 'flex', justifyContent: 'flex-end', px: 1 }}>
        <Button size="small" lang={locale} onClick={() => setMobileMenu(false)}
          sx={{ minHeight: 44, minWidth: 44 }}>
          {t('closeMenu', 'Close menu')}
        </Button>
      </Box>}
      <Typography variant="overline" lang={locale} sx={{ px: 2, overflowWrap: 'anywhere' }} color="text.secondary">
        {t('overview', 'Overview')}
      </Typography>
      <List dense disablePadding>
        {navButton('home', 'home')}
        {navButton('work', 'work')}
      </List>
      <Divider sx={{ my: 1 }} />
      {groups.map((group) => {
        const permitted = visibleNavigationKeys(group.keys, sourceKeys);
        if (!permitted.length) return null;
        return (
          <Box key={group.key} sx={{ mb: 1 }}>
            <Typography variant="overline" lang={locale} sx={{ px: 2, overflowWrap: 'anywhere' }} color="text.secondary">
              {t(group.key, group.key)}
            </Typography>
            <List dense disablePadding>
              {permitted.map((key) => (
                <ListItemButton
                  key={key}
                  selected={screen === 'module' && key === activeKey}
                  aria-current={screen === 'module' && key === activeKey ? 'page' : undefined}
                  onClick={() => openSection(key)}
                  sx={{ pl: 3 }}
                >
                  <ListItemText primary={<span lang={labels[locale][key] ? locale : undefined}>{t(key, sectionByKey.get(key)?.label ?? key)}</span>} sx={{ minWidth: 0, overflowWrap: 'anywhere' }} />
                </ListItemButton>
              ))}
            </List>
          </Box>
        );
      })}
    </Box>
  );

  const projectControl = projectSource !== 'none' ? (
    <Box sx={{ minWidth: { xs: '100%', sm: 250 }, maxWidth: 370 }}>
      {queriesReady && projectQuery.isError ? <Alert severity="error" lang={locale}>{t('error', 'Unable to load project context.')}</Alert> :
        !queriesReady || projectQuery.isPending || projectQuery.isFetching ? <Stack direction="row" spacing={1} alignItems="center" role="status" aria-live="polite" lang={locale}>
          <CircularProgress size={20} aria-label={t('loading', 'Loading')} />
          <Typography variant="body2">{t('loading', 'Loading authorized records…')}</Typography>
        </Stack> :
        projects.length === 0 ? <Alert severity="info" role="status" lang={locale}>{t('noProject', 'No accessible projects')}</Alert> :
        <FormControl size="small" fullWidth>
          <InputLabel id="v11-project-label" lang={locale}>{t('context', 'Project context')}</InputLabel>
          <Select
            labelId="v11-project-label"
            label={t('context', 'Project context')}
            value={selectedProjectId}
            onChange={(event) => setSelectedProjectId(event.target.value)}
          >
            {projects.map((p) => <MenuItem key={p.id} value={p.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{p.label}</MenuItem>)}
          </Select>
        </FormControl>}
    </Box>
  ) : null;

  const home = (
    <Stack spacing={3} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Box>
        <Typography variant="h4" fontWeight={700}><span lang={locale}>{t('welcome', 'Welcome')}</span>, {user.displayName}</Typography>
        <Typography color="text.secondary" lang={locale}>{t('roleHint', 'Permissions come from your signed-in account.')}</Typography>
      </Box>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
        <Card variant="outlined" sx={{ flex: 1 }}>
          <CardContent>
            <Typography color="text.secondary" variant="body2" lang={locale}>{t('sources', 'Available modules')}</Typography>
            <Typography variant="h4">{sections.length}</Typography>
          </CardContent>
        </Card>
        <Card variant="outlined" sx={{ flex: 2 }}>
          <CardContent>
            <Typography color="text.secondary" variant="body2" lang={locale}>{t('role', 'Assigned roles')}</Typography>
            <Stack direction="row" useFlexGap flexWrap="wrap" gap={1} sx={{ mt: 1 }}>
              {user.roleCodes.map((code) => <Chip key={code} label={code} variant="outlined" size="small"
                sx={{ maxWidth: '100%', height: 'auto', '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.5 } }} />)}
              {user.roleCodes.length === 0 && <Typography variant="body2">—</Typography>}
            </Stack>
          </CardContent>
        </Card>
      </Stack>
      <Typography variant="h6" lang={locale}>{t('shortcuts', 'Your workspaces')}</Typography>
      {sections.length === 0 ? <Alert severity="info" role="status" lang={locale}>{t('noModules', 'No application modules are available.')}</Alert> :
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(195px, 100%), 1fr))', gap: 2 }}>
          {(showAllModules ? sections : sections.slice(0, 8)).map((section) => (
            <Card variant="outlined" key={section.key}>
              <CardContent>
                <Button onClick={() => openSection(section.key)} lang={labels[locale][section.key] ? locale : undefined} sx={{ textAlign: 'left', justifyContent: 'flex-start', overflowWrap: 'anywhere' }}>
                  {t(section.key, section.label)}
                </Button>
              </CardContent>
            </Card>
          ))}
        </Box>}
      {sections.length > 8 && <Button variant="outlined" lang={locale} aria-expanded={showAllModules} onClick={()=>setShowAllModules(value=>!value)}>
        {t(showAllModules?'showFewerModules':'showAllModules',showAllModules?'Show fewer modules':'Show all modules')} ({sections.length})
      </Button>}
    </Stack>
  );

  const work = (
    <Stack spacing={2} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
      aria-busy={!queriesReady || (Boolean(selectedProjectId) && canReadPr && (prQuery.isPending || prQuery.isFetching))}>
      <Typography variant="h5" fontWeight={700} lang={locale}>{t('work', 'My Work')}</Typography>
      <Typography color="text.secondary" lang={locale}>{t('workIntro', 'Your purchasing work in the selected project.')}</Typography>
      {projectControl}
      {projectSource !== 'none' && <Typography variant="caption" color="text.secondary" lang={locale}>
        {t('contextHint', 'This context is for My Work only; legacy modules keep their own authorized filters.')}
      </Typography>}
      {!canReadPr ? <Alert severity="info" role="status" lang={locale}>{t('queueUnavailable', 'Purchasing list unavailable for your permissions.')}</Alert> :
        !queriesReady || projectQuery.isError || projectQuery.isPending || projectQuery.isFetching ? null :
        !selectedProjectId ? <Alert severity="info" role="status" lang={locale}>{t('empty', 'Select an authorized project to view purchasing work.')}</Alert> :
        prQuery.isPending || prQuery.isFetching ? <Stack direction="row" spacing={1} alignItems="center" role="status" aria-live="polite" lang={locale}><CircularProgress size={20} /><Typography>{t('loading', 'Loading records…')}</Typography></Stack> :
        prQuery.isError ? <Alert severity="error" lang={locale}>{t('error', 'Unable to load authorized source.')}</Alert> :
        myEditableRequests.length === 0 ? <Alert severity="info" role="status" lang={locale}>{t('noQueue', 'No editable purchase requests created by you.')}</Alert> :
        <Stack spacing={1}>
          {myEditableRequests.map((pr) => (
            <Card key={pr.id} variant="outlined">
              <CardContent>
                <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} spacing={1.5}>
                  <Box sx={{ flexGrow: 1 }}>
                    <Typography variant="subtitle1" fontWeight={600}>{pr.prNumber}</Typography>
                    <Typography variant="body2" color="text.secondary"><span lang={locale}>{t('number', 'Purchase request')}</span> · {pr._count.lines} <span lang={locale}>{t(pr._count.lines === 1 ? 'lineOne' : 'lineMany', pr._count.lines === 1 ? 'line' : 'lines')}</span></Typography>
                  </Box>
                  <Chip size="small" lang={locale} label={pr.lifecycleState === 'REJECTED' ? t('statusRejected', 'Rejected') : t('statusDraft', 'Draft')} color={pr.lifecycleState === 'REJECTED' ? 'warning' : 'default'} />
                  <Button variant="outlined" lang={locale} onClick={() => openPr(pr.id)}>
                    {t('open', 'Open in Purchase Requests')}
                  </Button>
                </Stack>
              </CardContent>
            </Card>
          ))}
        </Stack>}
      <Alert severity="info" role="note" lang={locale}>{t('sourceOnly', 'Approval eligibility is evaluated in the source module.')}</Alert>
    </Stack>
  );

  return (
    <MonetaryLocaleContext.Provider value={locale}>
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar color="inherit" position="sticky" elevation={0} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar sx={{ gap: { xs: 1, md: 2 }, flexWrap: { xs: 'wrap', md: 'nowrap' }, py: { xs: 1, md: 0 } }}>
          {isMobile && <Button lang={locale} onClick={() => setMobileMenu(true)} aria-label={t('menu', 'Menu')}
            aria-controls="v11-primary-navigation" aria-expanded={mobileMenu}
            sx={{ minHeight: 44, minWidth: 44 }}>{t('menu', 'Menu')}</Button>}
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography variant="h6" fontWeight={700}>Construction ERP</Typography>
            <Typography variant="caption" color="text.secondary">
              <span lang={locale}>{t('companySession', 'Company session')}</span> · {user.companyId.slice(0, 8)}
            </Typography>
          </Box>
          <FormControl size="small" sx={{ minWidth: 90 }}>
            <Select aria-label={t('language', 'Interface language')} value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
              <MenuItem value="en">EN</MenuItem>
              <MenuItem value="th">ไทย</MenuItem>
              <MenuItem value="zh-TW">繁中</MenuItem>
            </Select>
          </FormControl>
          <Button lang={locale} onClick={onLogout} disabled={logoutPending}>{t('signOut', 'Sign out')}</Button>
        </Toolbar>
      </AppBar>
      <Box sx={{ display: 'flex' }}>
        <Drawer
          variant={isMobile ? 'temporary' : 'permanent'}
          open={isMobile ? mobileMenu : true}
          onClose={() => setMobileMenu(false)}
          ModalProps={{ keepMounted: true }}
          sx={{ width: isMobile ? 0 : 252, flexShrink: 0, '& .MuiDrawer-paper': {
            width: isMobile ? 'min(252px, 100vw)' : 252, boxSizing: 'border-box', position: isMobile ? 'fixed' : 'relative',
            height: isMobile ? '100%' : 'calc(100vh - 64px)',
          } }}
        >
          {navigation}
        </Drawer>
        <Container component="main" maxWidth="xl" sx={{ py: 3, minWidth: 0, flex: 1 }}>
          <Stack spacing={2}>
            {alerts?.(openSection)}
            {screen === 'module' && activeSection &&
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                <span lang={locale}>{t('home', 'Home')}</span> / <span lang={labels[locale][activeSection.key] ? locale : undefined}>{t(activeSection.key, activeSection.label)}</span>
              </Typography>}
            {screen === 'module' && activeSection && ['projects','budget','sourcing','purchase-orders','subcontracts','finance','client-finance','payments','retention','finance-reports','cost-control','management','company'].includes(activeSection.key) && <MonetaryPolicyNotice />}
            {screen === 'home' ? home : screen === 'work' ? work :
              activeSection ? activeSection.content : <Alert severity="warning">{t('noModules', 'No available module.')}</Alert>}
          </Stack>
        </Container>
      </Box>
    </Box>
    </MonetaryLocaleContext.Provider>
  );
}
