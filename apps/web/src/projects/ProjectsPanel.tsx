import { CurrencyLabel, MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { FormEvent, useContext, useEffect, useRef, useState } from 'react';
import {
  Alert, Button, Card, CardContent, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { projectsApi, ProjectRecord } from '../api/projects';
import { ProjectCloseoutPanel } from './ProjectCloseoutPanel';
import { SiteChangesPanel } from './SiteChangesPanel';
import { canViewSiteChanges } from './site-change-policy';
import { StoreCoverPanel } from './StoreCoverPanel';
import { TeamMemberCard } from './TeamMemberCard';
import { lastDayHasPassed, teamEndDateText, thaiToday } from './team-end-date-policy';
import { costControlApi } from '../api/cost-control';
import {
  canOpenSourceLink,
  canWriteSourceForm,
  consumeSourceLinkKey,
  resolveLinkedProjectId,
  sourceLinkTarget,
  type SourceLinkSection,
  type SourceLinkTarget,
} from '../role-ui/source-link-policy';

const emptyProject = {
  projectCode: '', projectName: '', customerId: '', statusDefinitionId: '',
  contractValue: '0.00', location: '', description: '',
  plannedStartDate: '', plannedCompletionDate: '',
  actualStartDate: '', actualCompletionDate: '',
};

export function ProjectsPanel({
  permissions,
  roleCodes,
  initialProjectId,
  onOpenSource,
}: {
  permissions: string[];
  roleCodes: string[];
  initialProjectId?: string | undefined;
  onOpenSource?: ((target: SourceLinkTarget) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const canCreate = permissions.includes('projects.project.create');
  const canEdit = permissions.includes('projects.project.edit');
  const canArchive = permissions.includes('projects.project.archive');
  const canViewTeam = permissions.includes('projects.team.view');
  const canManageTeam = permissions.includes('projects.team.manage');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState('all');
  const [selected, setSelected] = useState<ProjectRecord | null>(null);
  const [form, setForm] = useState(emptyProject);
  const [employeeId, setEmployeeId] = useState('');
  const [projectRole, setProjectRole] = useState('');
  const [memberEndDate, setMemberEndDate] = useState('');
  const teamText = teamEndDateText(useContext(MonetaryLocaleContext));
  const memberEndPassed = lastDayHasPassed(memberEndDate, thaiToday());
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const appliedSourceProject = useRef('');

  const projects = useQuery({
    queryKey: ['projects', search, active],
    queryFn: () => projectsApi.list(search, active),
  });
  // Reuse Cost Control's own authenticated source list instead of guessing
  // archived Project eligibility from contract value or status.
  const costProjects = useQuery({
    queryKey: ['cost-control-projects'],
    queryFn: costControlApi.projects,
    enabled: Boolean(onOpenSource && canOpenSourceLink('cost-control', permissions)),
  });
  const canOpenCostProject = (project: ProjectRecord) =>
    costProjects.isSuccess &&
    !costProjects.isFetching &&
    Boolean(resolveLinkedProjectId(project.id, costProjects.data?.data ?? []));

  const options = useQuery({
    queryKey: ['projects', 'edit-options'],
    queryFn: projectsApi.editOptions,
    enabled: canCreate || canEdit,
  });
  const members = useQuery({
    queryKey: ['projects', selected?.id, 'members'],
    queryFn: () => projectsApi.members(selected!.id),
    enabled: Boolean(selected && canViewTeam),
  });
  const memberOptions = useQuery({
    queryKey: ['projects', selected?.id, 'member-options'],
    queryFn: () => projectsApi.memberOptions(selected!.id),
    enabled: Boolean(selected && canManageTeam),
  });
  const contacts = useQuery({
    queryKey: ['projects', selected?.id, 'contacts'],
    queryFn: () => projectsApi.contacts(selected!.id),
    enabled: Boolean(selected && canViewTeam),
  });

  useEffect(() => {
    if (!initialProjectId) return;
    if (search !== '' || active !== 'all') {
      setSearch('');
      setActive('all');
      return;
    }
    if (!projects.isSuccess || projects.isFetching) return;
    if (!consumeSourceLinkKey(appliedSourceProject, initialProjectId)) return;
    const resolvedProjectId = resolveLinkedProjectId(
      initialProjectId,
      projects.data?.data ?? [],
    );
    const linkedProject = (projects.data?.data ?? []).find(
      (project) => project.id === resolvedProjectId,
    );
    if (linkedProject) {
      edit(linkedProject);
      return;
    }
    setSelected(null);
    setForm(emptyProject);
  }, [
    active,
    initialProjectId,
    projects.data,
    projects.isFetching,
    projects.isSuccess,
    search,
  ]);

  function openProjectSource(
    sectionKey: SourceLinkSection,
    project: ProjectRecord,
  ) {
    if (!onOpenSource || !canOpenSourceLink(sectionKey, permissions)) return;
    if (sectionKey === 'cost-control' && !canOpenCostProject(project)) return;
    const target = sourceLinkTarget(
      sectionKey,
      project.id,
      project.id,
      undefined,
      'project',
    );
    if (target) onOpenSource(target);
  }

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
      queryClient.invalidateQueries({ queryKey: ['cost-control-projects'] }),
    ]);
  };

  const save = useMutation({
    mutationFn: () =>
      selected
        ? projectsApi.update(selected.id, {
            ...form,
            actualStartDate: form.actualStartDate || null,
            actualCompletionDate: form.actualCompletionDate || null,
          })
        : projectsApi.create({
            projectCode: form.projectCode,
            projectName: form.projectName,
            customerId: form.customerId,
            statusDefinitionId: form.statusDefinitionId,
            contractValue: form.contractValue,
            location: form.location,
            description: form.description,
            plannedStartDate: form.plannedStartDate,
            plannedCompletionDate: form.plannedCompletionDate,
          }),
    onSuccess: async (result) => {
      setSelected(result.data);
      await refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (project: ProjectRecord) =>
      projectsApi.setActive(project.id, !project.isActive),
    onSuccess: refresh,
  });
  const addMember = useMutation({
    mutationFn: () => projectsApi.addMember(selected!.id, {
      employeeId, projectRole,
      ...(memberEndDate ? { endDate: memberEndDate } : {}),
    }),
    onSuccess: async () => {
      setEmployeeId(''); setProjectRole(''); setMemberEndDate('');
      await queryClient.invalidateQueries({ queryKey: ['projects', selected?.id, 'members'] });
    },
  });
  const addContact = useMutation({
    mutationFn: () => projectsApi.addContact(selected!.id, {
      contactName,
      ...(contactEmail ? { email: contactEmail } : {}),
    }),
    onSuccess: async () => {
      setContactName(''); setContactEmail('');
      await queryClient.invalidateQueries({ queryKey: ['projects', selected?.id, 'contacts'] });
    },
  });

  function edit(project: ProjectRecord) {
    setSelected(project);
    setForm({
      projectCode: project.projectCode,
      projectName: project.projectName,
      customerId: project.customer.id,
      statusDefinitionId: project.statusDefinition.id,
      contractValue: project.contractValue,
      location: project.location ?? '',
      description: project.description ?? '',
      plannedStartDate: project.plannedStartDate.slice(0, 10),
      plannedCompletionDate: project.plannedCompletionDate.slice(0, 10),
      actualStartDate: project.actualStartDate?.slice(0, 10) ?? '',
      actualCompletionDate: project.actualCompletionDate?.slice(0, 10) ?? '',
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canWriteSourceForm(canCreate, canEdit, Boolean(selected))) return;
    save.mutate();
  }

  return (
    <Stack spacing={3}>
      {!selected && canViewSiteChanges(permissions, roleCodes) ? <SiteChangesPanel /> : null}
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
        <TextField label="Search Projects" value={search} onChange={(e) => setSearch(e.target.value)} fullWidth />
        <TextField select label="Status" value={active} onChange={(e) => setActive(e.target.value)} sx={{ minWidth: 180 }}>
          <MenuItem value="all">All</MenuItem>
          <MenuItem value="true">Active</MenuItem>
          <MenuItem value="false">Archived</MenuItem>
        </TextField>
        {canCreate ? (
          <Button variant="contained" onClick={() => { setSelected(null); setForm(emptyProject); }}>
            New Project
          </Button>
        ) : null}
      </Stack>

      {projects.isError ? <Alert severity="error">Unable to load Projects.</Alert> : null}
      <Stack spacing={1}>
        {(projects.data?.data ?? []).map((project) => (
          <Card
            key={project.id}
            variant="outlined"
            sx={
              selected?.id === project.id
                ? { borderColor: 'primary.main', borderWidth: 2 }
                : undefined
            }
          >
            <CardContent>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} justifyContent="space-between">
                <div>
                  <Typography fontWeight={600}>{project.projectCode} · {project.projectName}</Typography>
                  <Typography color="text.secondary">
                    {project.customer.customerName} · {project.statusDefinition.statusLabel} · {project.isActive ? 'Active' : 'Archived'}
                  </Typography>
                  <Typography variant="body2">
                    {project.plannedStartDate.slice(0, 10)} → {project.plannedCompletionDate.slice(0, 10)} · Contract <CurrencyLabel code={project.contractCurrencyCode} /> {project.contractValue}
                  </Typography>
                </div>
                <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
                  <Button size="small" onClick={() => edit(project)}>Open</Button>
                  {project.isActive &&
                  canOpenSourceLink('wbs', permissions) &&
                  onOpenSource ? (
                    <Button size="small" onClick={() => openProjectSource('wbs', project)}>WBS</Button>
                  ) : null}
                  {project.isActive &&
                  canOpenSourceLink('scheduling', permissions) &&
                  onOpenSource ? (
                    <Button size="small" onClick={() => openProjectSource('scheduling', project)}>Schedule</Button>
                  ) : null}
                  {project.isActive &&
                  canOpenSourceLink('budget', permissions) &&
                  onOpenSource ? (
                    <Button size="small" onClick={() => openProjectSource('budget', project)}>Budget</Button>
                  ) : null}
                  {project.isActive &&
                  canOpenSourceLink('site-execution', permissions) &&
                  onOpenSource ? (
                    <Button size="small" onClick={() => openProjectSource('site-execution', project)}>Site</Button>
                  ) : null}
                  {canOpenSourceLink('cost-control', permissions) &&
                  canOpenCostProject(project) &&
                  onOpenSource ? (
                    <Button size="small" onClick={() => openProjectSource('cost-control', project)}>Cost</Button>
                  ) : null}
                  {project.isActive &&
                  canOpenSourceLink('management', permissions) &&
                  onOpenSource ? (
                    <Button size="small" onClick={() => openProjectSource('management', project)}>Management</Button>
                  ) : null}
                  {canArchive ? (
                    <Button size="small" onClick={() => toggle.mutate(project)}>
                      {project.isActive ? 'Archive' : 'Reactivate'}
                    </Button>
                  ) : null}
                </Stack>
              </Stack>
            </CardContent>
          </Card>
        ))}
      </Stack>

      {canWriteSourceForm(canCreate, canEdit, Boolean(selected)) ? (
        <Card variant="outlined">
          <CardContent>
            <Stack component="form" spacing={2} onSubmit={submit}>
              <Typography variant="h6">{selected ? 'Edit Project' : 'Create Project'}</Typography>
              {save.isError ? <Alert severity="error">Unable to save Project. Check the entered data and your access.</Alert> : null}
              <TextField label="Project Code" value={form.projectCode} onChange={(e) => setForm({ ...form, projectCode: e.target.value })} required />
              <TextField label="Project Name" value={form.projectName} onChange={(e) => setForm({ ...form, projectName: e.target.value })} required />
              <TextField select label="Customer" value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })} required>
                {(options.data?.data.customers ?? []).map((item) => (
                  <MenuItem key={item.id} value={item.id}>{String(item.customerCode)} · {String(item.customerName)}</MenuItem>
                ))}
              </TextField>
              <TextField select label="Project Status" value={form.statusDefinitionId} onChange={(e) => setForm({ ...form, statusDefinitionId: e.target.value })} required>
                {(options.data?.data.statuses ?? []).map((item) => (
                  <MenuItem key={item.id} value={item.id}>{String(item.statusCode)} · {String(item.statusLabel)}</MenuItem>
                ))}
              </TextField>
              <TextField label="Contract Value (new contracts: THB)" type="number" value={form.contractValue} onChange={(e) => setForm({ ...form, contractValue: e.target.value })} required />
              <TextField label="Location" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
              <TextField label="Description" multiline minRows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField label="Planned Start" type="date" value={form.plannedStartDate} onChange={(e) => setForm({ ...form, plannedStartDate: e.target.value })} InputLabelProps={{ shrink: true }} required fullWidth />
                <TextField label="Planned Completion" type="date" value={form.plannedCompletionDate} onChange={(e) => setForm({ ...form, plannedCompletionDate: e.target.value })} InputLabelProps={{ shrink: true }} required fullWidth />
              </Stack>
              {selected ? (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                  <TextField label="Actual Start" type="date" value={form.actualStartDate} onChange={(e) => setForm({ ...form, actualStartDate: e.target.value })} InputLabelProps={{ shrink: true }} fullWidth />
                  <TextField label="Actual Completion" type="date" value={form.actualCompletionDate} onChange={(e) => setForm({ ...form, actualCompletionDate: e.target.value })} InputLabelProps={{ shrink: true }} fullWidth />
                </Stack>
              ) : null}
              <Button type="submit" variant="contained" disabled={save.isPending}>{selected ? 'Save Changes' : 'Create Project'}</Button>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {selected && canViewSiteChanges(permissions, roleCodes)
        ? <SiteChangesPanel key={selected.id} projectId={selected.id} /> : null}

      {selected && permissions.includes('projects.project.view') &&
        roleCodes.some(role=>['PROJECT_MANAGER','MANAGEMENT','FINANCE_MANAGER'].includes(role)) ?
        <ProjectCloseoutPanel key={selected.id} projectId={selected.id}
          permissions={permissions} roleCodes={roleCodes}/> : null}

      {selected && canViewTeam ? (
        <Stack spacing={2}>
          <Typography variant="h6">Project Team</Typography>
          {(members.data?.data ?? []).map((member) => (
            <TeamMemberCard key={member.id} projectId={selected.id} member={member} canManage={canManageTeam} />
          ))}
          {canManageTeam ? (
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
              <TextField select label="Employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} fullWidth>
                {(memberOptions.data?.data ?? []).map((item) => <MenuItem key={item.id} value={item.id}>{String(item.employeeCode)} · {String(item.employeeName)}</MenuItem>)}
              </TextField>
              <TextField label="Project Role" value={projectRole} onChange={(e) => setProjectRole(e.target.value)} fullWidth />
              <TextField type="date" label={teamText.last} helperText={teamText.help} value={memberEndDate}
                slotProps={{ inputLabel: { shrink: true } }} onChange={(e) => setMemberEndDate(e.target.value)} fullWidth />
              <Button variant="outlined" sx={{ alignSelf: { md: 'flex-start' }, flexShrink: 0, minHeight: 56 }} color={memberEndPassed ? 'error' : 'primary'} disabled={!employeeId || !projectRole || addMember.isPending} onClick={() => addMember.mutate()}>{memberEndPassed ? teamText.addEnded : teamText.add}</Button>
            </Stack>
          ) : null}
          {addMember.error ? <Alert severity="error">{addMember.error.message}</Alert> : null}
          {canManageTeam && memberEndPassed ? <Alert severity="warning">{teamText.past}</Alert> : null}

          <StoreCoverPanel key={selected.id} projectId={selected.id} />

          <Typography variant="h6">Project Contacts</Typography>
          {(contacts.data?.data ?? []).map((contact) => (
            <Card key={contact.id} variant="outlined"><CardContent>
              <Typography fontWeight={600}>{contact.contactName}{contact.roleOrTitle ? ' · ' + contact.roleOrTitle : ''}</Typography>
              <Typography variant="body2" color="text.secondary">{contact.organizationName ?? ''}{contact.email ? ' · ' + contact.email : ''}{contact.phone ? ' · ' + contact.phone : ''}</Typography>
            </CardContent></Card>
          ))}
          {canManageTeam ? (
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
              <TextField label="Contact Name" value={contactName} onChange={(e) => setContactName(e.target.value)} fullWidth />
              <TextField label="Email" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} fullWidth />
              <Button variant="outlined" disabled={!contactName || addContact.isPending} onClick={() => addContact.mutate()}>Add Contact</Button>
            </Stack>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );
}
