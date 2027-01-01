import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, SectionList, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { Check, ChevronLeft, ChevronRight, Cpu, Plus, RotateCw, Search, X } from 'lucide-react-native';
import { randomUUID } from 'expo-crypto';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { acceptsArguments, type CommandCatalog, type CommandResult, type ModelChoice, type Pairing, type SlashCommand, type Thread } from '../shared';
import { loadCommands, post } from './api';
import { color, s } from './ui';

type Props = {
  device: Pairing;
  thread: Thread;
  offline: boolean;
  initial?: { name: string; args: string };
  dismiss: () => void;
  sent: (name: string, result: CommandResult) => void;
};

type Draft = { name: string; args: string; description: string };
type Page = { kind: 'home' | 'models' | 'effort' | 'commands' }
  | { kind: 'lookup'; name: string }
  | { kind: 'compose'; command: SlashCommand }
  | { kind: 'review'; draft: Draft };

const lifecycle = [
  { name: 'new', description: 'Start a fresh conversation', icon: Plus },
  { name: 'restart', description: 'Restart OMP', icon: RotateCw },
];
const warnings: Record<string, string> = {
  new: 'This switches the terminal to a fresh conversation. Your current conversation stays saved.',
  restart: 'This restarts OMP and reopens this session. The terminal may briefly disconnect.',
  clear: 'This clears the context in this session. The model will no longer use earlier messages.',
  delete: 'This deletes the current saved conversation and starts a new one.',
  fresh: 'This resets the provider’s conversation state without clearing the local transcript.',
  compact: 'This replaces some conversation context with a shorter summary.',
  shake: 'This removes some content from the active conversation context.',
  exit: 'This exits OMP in this terminal.',
  quit: 'This exits OMP in this terminal.',
  logout: 'This can sign out a provider on the workstation, affecting other sessions too.',
};
const recentByProfile = new Map<string, string[]>();
const noEfforts: string[] = [];
const sheetTitles = {
  home: 'Oh My Pi', models: 'Choose a model', effort: 'Reasoning effort',
  commands: 'Slash commands', lookup: 'Slash command', review: 'Review command',
};

function commandPage(command: SlashCommand): Page {
  const { name, description } = command;
  if (name === 'model') return { kind: 'models' };
  if (name === 'effort') return { kind: 'effort' };
  if (!acceptsArguments(name)) return { kind: 'review', draft: { name, args: '', description } };
  return { kind: 'compose', command };
}

function rememberModel(profileKey: string, selector: string) {
  const previous = recentByProfile.get(profileKey) ?? [];
  if (previous[0] !== selector) recentByProfile.set(profileKey, [selector, ...previous.filter(id => id !== selector)].slice(0, 6));
}

function modelSections(models: ModelChoice[], query: string, active: string | undefined, recent: string[]) {
  if (query) {
    const terms = query.split(/\s+/);
    const data = models.filter(model => {
      const text = `${model.name} ${model.selector} ${model.roles?.join(' ') ?? ''}`.toLowerCase();
      return terms.every(term => text.includes(term));
    });
    return data.length ? [{ title: 'Results', data }] : [];
  }
  const current: ModelChoice[] = [];
  const history: ModelChoice[] = [];
  const roles: ModelChoice[] = [];
  const others: ModelChoice[] = [];
  for (const model of models) {
    if (model.selector === active) current.push(model);
    else if (recent.includes(model.selector)) history.push(model);
    else if (model.roles?.length) roles.push(model);
    else others.push(model);
  }
  history.sort((a, b) => recent.indexOf(a.selector) - recent.indexOf(b.selector));
  return [
    { title: 'Active', data: current }, { title: 'Recent', data: history },
    { title: 'Model roles', data: roles }, { title: 'Available models', data: others },
  ].filter(section => section.data.length);
}

function commandWarning({ name, args }: Draft) {
  if (Object.hasOwn(warnings, name)) return warnings[name];
  if (/^(?:delete|remove|reset|clear|purge|uninstall|unauth|stop|kill)(?:\s|$)/i.test(args)) {
    return 'This action may remove data or stop work on the workstation. Check the command before running it.';
  }
}

function effortLabel(effort: string) {
  return effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1);
}

function SearchField({ label, id, value, change }: {
  label: string; id: string; value: string; change: (value: string) => void;
}) {
  return <View style={[s.row, styles.search]}>
    <Search size={18} color={color.muted} />
    <TextInput accessibilityLabel={label} testID={id} placeholder={label} placeholderTextColor={color.muted}
      style={styles.searchInput} value={value} onChangeText={change} autoCapitalize="none" autoCorrect={false} returnKeyType="search" />
    {value ? <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${label.toLowerCase()}`} style={styles.searchClear}
      onPress={() => change('')}><X size={17} color={color.muted} /></Pressable> : null}
  </View>;
}

function Chip({ label, selected, disabled, id, press }: {
  label: string; selected: boolean; disabled?: boolean; id?: string; press: () => void;
}) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityState={{ selected, disabled }}
    disabled={disabled} onPress={press}
    style={({ pressed }) => [styles.chip, selected && styles.selected, disabled && !selected && s.disabled, pressed && s.pressed]}>
    <Text style={[styles.chipText, selected && styles.accent]}>{label}</Text>
  </Pressable>;
}

export function OmpCommands(props: Props) {
  const { device, thread, initial } = props;
  return <CommandSheet key={JSON.stringify([device.origin, thread.id, thread.profile, initial?.name, initial?.args])} {...props} />;
}

function CommandSheet({ device, thread, offline, initial, dismiss, sent }: Props) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [pages, setPages] = useState<Page[]>(() => {
    const root: Page[] = [{ kind: 'home' }];
    if (!initial) return root;
    const command = lifecycle.find(entry => entry.name === initial.name);
    if (command) root.push(commandPage(command));
    else if (initial.name === 'model') return [{ kind: 'models' }];
    else if (initial.name === 'effort') return [{ kind: 'effort' }];
    else root.push({ kind: 'lookup', name: initial.name });
    return root;
  });
  const [catalog, setCatalog] = useState<CommandCatalog>();
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [modelSearch, setModelSearch] = useState(initial?.name === 'model' ? initial.args : '');
  const [commandSearch, setCommandSearch] = useState('');
  const [args, setArgs] = useState(initial?.args ?? '');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  const attempts = useRef<Map<string, string> | null>(null);
  const target = pages[pages.length - 1];
  const picked = target.kind === 'lookup'
    ? catalog?.commands.find(command => command.name === target.name || command.aliases?.includes(target.name))
    : undefined;
  const page = picked ? commandPage(picked) : target;
  const path = `/sessions/${encodeURIComponent(thread.id)}`;
  const profileKey = JSON.stringify([device.origin, thread.profile ?? '']);
  const model = useMemo(() => {
    if (!thread.model || !catalog) return;
    const selector = catalog.models.find(choice => choice.selector === thread.model);
    if (selector) return selector;
    const label = thread.model.replace(/^Claude /, '');
    return catalog.models.find(choice => choice.name === thread.model)
      ?? catalog.models.find(choice => choice.name.replace(/^Claude /, '') === label);
  }, [catalog, thread.model]);
  const activeSelector = model?.selector ?? thread.model;
  const efforts = model?.efforts ?? noEfforts;
  const effortText = thread.effort === 'auto' && thread.effectiveEffort
    ? `Auto · ${effortLabel(thread.effectiveEffort)} now` : thread.effort ? effortLabel(thread.effort) : 'Not reported';
  const unavailable = offline ? 'Workstation offline.' : thread.blocked ? 'Resolve the pending prompt before running a command.'
    : thread.busy ? 'OMP is working. You can view settings and run commands when it’s idle.' : '';
  const terminalNote = 'Without a terminal, only model and effort changes are available.';
  const noTerminal = !thread.terminal && !thread.managed;
  const models = useMemo(() => page.kind === 'models' && catalog
    ? modelSections(catalog.models, modelSearch.trim().toLowerCase(), activeSelector, recentByProfile.get(profileKey) ?? []) : [],
  [page.kind, catalog, modelSearch, activeSelector, profileKey]);
  const commands = useMemo(() => {
    if (page.kind !== 'commands' || !catalog) return [];
    const query = commandSearch.trim().toLowerCase().replace(/^\/+/, '');
    if (!query) return catalog.commands;
    const matching = catalog.commands.filter(command => command.name.toLowerCase().includes(query)
      || command.aliases?.some(alias => alias.toLowerCase().includes(query))
      || command.description.toLowerCase().includes(query));
    const exact = matching.findIndex(command => command.name.toLowerCase() === query
      || command.aliases?.some(alias => alias.toLowerCase() === query));
    if (exact > 0) matching.unshift(...matching.splice(exact, 1));
    return matching;
  }, [catalog, commandSearch, page.kind]);

  useEffect(() => {
    if (activeSelector?.includes('/')) rememberModel(profileKey, activeSelector);
  }, [profileKey, activeSelector]);

  useEffect(() => {
    if (offline) return;
    let live = true;
    setLoadError('');
    loadCommands(device, thread.id).then(result => {
      if (live) setCatalog(result);
    }, cause => {
      if (!live) return;
      setCatalog(undefined);
      setLoadError((cause as Error).message);
    });
    return () => { live = false; };
  }, [device, offline, thread.id, reload]);

  function reason(name: string) {
    return unavailable || (noTerminal && name !== 'model' && name !== 'effort' ? terminalNote : '');
  }

  function go(next: Page) {
    if (submitting.current) return;
    Keyboard.dismiss();
    setError('');
    setPages(current => [...current, next]);
  }

  function back() {
    if (submitting.current) return;
    Keyboard.dismiss();
    setError('');
    setPages(current => current.length > 1 ? current.slice(0, -1) : current);
  }

  function cancel() {
    if (submitting.current) return;
    Keyboard.dismiss();
    dismiss();
  }

  function review(name: string, args: string, description: string) {
    go({ kind: 'review', draft: { name, args, description } });
  }

  function select(command: SlashCommand) {
    const next = commandPage(command);
    if (next.kind === 'models') setModelSearch('');
    if (next.kind === 'compose') setArgs('');
    go(next);
  }

  async function run({ name, args }: Draft) {
    if (submitting.current || reason(name)) return;
    submitting.current = true;
    setSending(true);
    setError('');
    let result: CommandResult;
    try {
      const key = JSON.stringify([name, args]);
      const ids = attempts.current ??= new Map();
      let requestId = ids.get(key);
      if (!requestId) ids.set(key, requestId = randomUUID());
      result = await post<CommandResult>(device, `${path}/command`, { requestId, name, args });
    } catch (cause) {
      setError((cause as Error).message);
      setSending(false);
      submitting.current = false;
      return;
    }
    if (name === 'model') rememberModel(profileKey, args);
    sent(name, result);
  }

  function catalogFeedback(empty: string) {
    if (catalog) return <Text style={s.muted}>{empty}</Text>;
    if (offline) return <Text style={s.muted}>Choices load when the workstation is online.</Text>;
    return loadError ? <View style={styles.section}>
      <Text accessibilityLiveRegion="polite" style={styles.error}>{loadError}</Text>
      <Pressable accessibilityRole="button" style={styles.retry} onPress={() => { setLoadError(''); setReload(value => value + 1); }}>
        <Text style={styles.accent}>Retry loading choices</Text>
      </Pressable>
    </View> : <View style={s.row}>
      <ActivityIndicator color={color.lime} /><Text style={s.muted}>Loading choices…</Text>
    </View>;
  }

  function effortChoices() {
    return <View style={styles.section}>
      <View style={[s.between, styles.effortHeading]}>
        <Text style={s.label}>REASONING EFFORT</Text>
        <Text testID="omp-active-effort" style={styles.currentEffort}>{effortText}</Text>
      </View>
      {efforts.length ? <View style={styles.chips}>
        {efforts.map(effort => <Chip key={effort} id={`omp-effort-${effort}`} label={effortLabel(effort)}
          selected={effort === thread.effort} disabled={!!unavailable || effort === thread.effort}
          press={() => review('effort', effort, `Set reasoning effort to ${effortLabel(effort)}.`)} />)}
      </View> : catalogFeedback(model ? 'This model has no adjustable effort.' : 'No effort choices reported for the active model.')}
    </View>;
  }

  function primary(label: string, id: string, press: () => void, disabled = false, warning = false) {
    return <Pressable accessibilityRole="button" accessibilityLabel={sending ? 'Running command' : label} testID={id} disabled={disabled || sending}
      accessibilityState={{ busy: sending, disabled: disabled || sending }} onPress={press}
      style={({ pressed }) => [styles.primary, warning && styles.destructive, disabled && s.disabled, pressed && s.pressed]}>
      {sending && <ActivityIndicator color={color.ink} />}
      <Text style={s.actionLabel}>{sending ? 'Running…' : label}</Text>
    </Pressable>;
  }

  function content() {
    if (page.kind === 'home') return <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={s.label}>ACTIVE MODEL</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Choose a model. Active model: ${thread.model ?? 'not reported'}`}
          testID="omp-model-picker" onPress={() => { setModelSearch(''); go({ kind: 'models' }); }}
          style={({ pressed }) => [styles.card, s.row, pressed && s.pressed]}>
          <View style={styles.modelIcon}><Cpu size={20} color={color.lime} /></View>
          <View style={styles.grow}>
            <Text testID="omp-active-model" style={styles.itemTitle} numberOfLines={2}>{model?.name || thread.model || 'Not reported'}</Text>
            {!!model && model.name !== model.selector && <Text style={s.caption} numberOfLines={1}>{model.selector}</Text>}
          </View>
          <ChevronRight size={18} color={color.muted} />
        </Pressable>
      </View>
      {effortChoices()}
      <View style={styles.section}>
        <Text style={s.label}>SESSION ACTIONS</Text>
        <View style={styles.quickActions}>
          {lifecycle.map(({ name, description, icon: Icon }) => <Pressable key={name} accessibilityRole="button"
            accessibilityLabel={`/${name}`} accessibilityHint={description}
            testID={`omp-${name}`} disabled={!!reason(name)} onPress={() => review(name, '', description)}
            style={({ pressed }) => [styles.card, styles.quickAction, !!reason(name) && s.disabled, pressed && s.pressed]}>
            <Icon size={20} color={color.lime} />
            <Text style={styles.commandTitle}>/{name}</Text>
            <Text style={s.caption}>{description}</Text>
          </Pressable>)}
        </View>
        {noTerminal && <Text style={s.caption}>{terminalNote}</Text>}
      </View>
      <Pressable accessibilityRole="button" testID="omp-command-catalog" onPress={() => { setCommandSearch(''); go({ kind: 'commands' }); }}
        style={({ pressed }) => [styles.card, s.row, pressed && s.pressed]}>
        <Search size={20} color={color.lime} />
        <View style={styles.grow}>
          <Text style={styles.itemTitle}>Browse slash commands</Text>
          <Text style={s.caption}>Find commands and review what will run.</Text>
        </View>
        <ChevronRight size={18} color={color.muted} />
      </Pressable>
    </ScrollView>;

    if (page.kind === 'models') return <>
      <SearchField label="Search models" id="omp-model-search" value={modelSearch} change={setModelSearch} />
      <SectionList style={styles.scroll} contentContainerStyle={styles.listContent} sections={models}
        keyExtractor={choice => choice.selector} initialNumToRender={10} maxToRenderPerBatch={10} windowSize={5}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" stickySectionHeadersEnabled={false}
        ListEmptyComponent={catalogFeedback(modelSearch.trim() ? 'No matching models.' : 'No models reported for this profile.')}
        renderSectionHeader={({ section }) => <Text style={styles.listHeading}>{section.title}</Text>}
        renderItem={({ item }) => {
          const selected = item.selector === activeSelector;
          return <Pressable accessibilityRole="radio" testID={`omp-model-${item.selector}`}
            accessibilityLabel={`${item.name}, ${item.selector}${item.roles?.length ? `, roles: ${item.roles.join(', ')}` : ''}`}
            accessibilityState={{ checked: selected, disabled: selected || !!unavailable }}
            disabled={selected || !!unavailable} onPress={() => review('model', item.selector, `Switch to ${item.name}.`)}
            style={({ pressed }) => [styles.listRow, s.row, selected && styles.selected, !!unavailable && !selected && s.disabled, pressed && s.pressed]}>
            <View style={styles.grow}>
              <Text style={styles.itemTitle} numberOfLines={2}>{item.name}</Text>
              {item.name !== item.selector && <Text style={s.caption} numberOfLines={2}>{item.selector}</Text>}
              {!!item.roles?.length && <Text style={[s.caption, styles.accent]} numberOfLines={2}>Roles: {item.roles.join(' · ')}</Text>}
            </View>
            {selected ? <Check size={19} color={color.lime} /> : <ChevronRight size={17} color={color.muted} />}
          </Pressable>;
        }} />
    </>;

    if (page.kind === 'commands') return <>
      <SearchField label="Search slash commands" id="omp-command-search" value={commandSearch} change={setCommandSearch} />
      {noTerminal && <Text style={s.caption}>{terminalNote}</Text>}
      <FlatList style={styles.scroll} contentContainerStyle={styles.listContent} data={commands}
        keyExtractor={command => command.name} initialNumToRender={10} maxToRenderPerBatch={10} windowSize={5}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        ListEmptyComponent={catalogFeedback(commandSearch.trim() ? 'No matching commands.' : 'No slash commands reported.')}
        renderItem={({ item }) => {
          const disabled = noTerminal && item.name !== 'model' && item.name !== 'effort';
          return <Pressable accessibilityRole="button" testID={`omp-command-${item.name}`} disabled={disabled}
            onPress={() => select(item)} style={({ pressed }) => [styles.listRow, s.row, disabled && s.disabled, pressed && s.pressed]}>
            <View style={styles.grow}>
              <Text style={styles.commandTitle}>/{item.name}</Text>
              <Text style={s.caption} numberOfLines={3}>{item.description}</Text>
              {!!item.aliases?.length && <Text style={s.caption} numberOfLines={2}>Aliases: {item.aliases.map(alias => `/${alias}`).join(', ')}</Text>}
            </View>
            <ChevronRight size={17} color={color.muted} />
          </Pressable>;
        }} />
    </>;

    if (page.kind === 'lookup') return <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      {catalogFeedback(`/${page.name} isn’t in this session’s command catalog.`)}
    </ScrollView>;

    if (page.kind === 'effort') return <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      {!!thread.model && <Text style={s.muted}>Model: {model?.name || thread.model}</Text>}
      {effortChoices()}
    </ScrollView>;

    if (page.kind === 'compose') {
      const { command } = page;
      const subcommand = command.subcommands?.find(option => args.trimStart() === option || args.trimStart().startsWith(`${option} `));
      const invalidArgs = /[\u0000-\u001f\u007f-\u009f]/.test(args);
      return <ScrollView style={styles.scroll} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <Text style={s.muted}>{command.description}</Text>
        <View style={styles.section}>
          <Text style={s.label}>ARGUMENTS</Text>
          <TextInput accessibilityLabel="Command arguments" testID="omp-command-args" style={styles.args}
            value={args} onChangeText={setArgs} placeholder="Optional arguments" placeholderTextColor={color.muted}
            autoCapitalize="none" autoCorrect={false} />
          {!!command.hint && <Text style={s.caption}>{command.hint}</Text>}
          {invalidArgs && <Text style={styles.error}>Arguments must be on one line without control characters.</Text>}
        </View>
        {!!command.subcommands?.length && <View style={styles.section}>
          <Text style={s.label}>SUBCOMMANDS</Text>
          <View style={styles.chips}>
            {command.subcommands.map(option => <Chip key={option} label={option} selected={option === subcommand} press={() => {
              const rest = subcommand ? args.trimStart().slice(subcommand.length).trimStart() : args.trimStart();
              setArgs([option === subcommand ? '' : option, rest].filter(Boolean).join(' '));
            }} />)}
          </View>
        </View>}
        {primary('Review command', 'omp-command-review', () => review(command.name, args.trim(), command.description), invalidArgs)}
      </ScrollView>;
    }

    if (page.kind === 'review') {
      const { draft } = page;
      const warning = commandWarning(draft);
      const blocked = reason(draft.name);
      return <>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <Text style={s.muted}>{draft.description}</Text>
          <View style={styles.section}>
            <Text style={s.label}>COMMAND TO RUN</Text>
            <Text testID="omp-command-preview" selectable style={styles.preview}>/{draft.name}{draft.args ? ` ${draft.args}` : ''}</Text>
          </View>
          {warning ? <View style={styles.warning}>
            <Text style={styles.warningTitle}>Before you run</Text>
            <Text style={s.muted}>{warning}</Text>
          </View> : <Text style={s.caption}>Runs in this session on your workstation.</Text>}
          {blocked && !unavailable ? <Text style={styles.error}>{blocked}</Text> : null}
          {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        </ScrollView>
        {primary('Run command', 'omp-command-run', () => { void run(draft); }, !!blocked, !!warning)}
      </>;
    }
    return null;
  }

  const sheetHeight = page.kind === 'effort' ? 330 : page.kind === 'review' ? 430 : page.kind === 'home' ? 620 : 720;
  return <Modal transparent visible animationType="fade" onRequestClose={cancel}>
    <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={cancel} disabled={sending} />
      <View accessibilityViewIsModal testID="omp-controls"
        style={[styles.sheet, { height: Math.min(height * 0.9, sheetHeight), paddingBottom: Math.max(16, insets.bottom) }]}>
        <View style={styles.handle} />
        <View style={s.row}>
          {pages.length > 1 && <Pressable accessibilityRole="button" accessibilityLabel="Back" testID="omp-command-back"
            style={s.iconButton} disabled={sending} onPress={back}><ChevronLeft size={24} color={color.white} /></Pressable>}
          <View style={styles.grow}>
            <Text accessibilityRole="header" style={styles.heading}>{page.kind === 'compose' ? `/${page.command.name}` : sheetTitles[page.kind]}</Text>
            {(page.kind === 'home' || page.kind === 'models') && <Text style={s.caption}>Profile: {thread.profile || 'Personal'}</Text>}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss Oh My Pi controls" style={s.iconButton}
            disabled={sending} onPress={cancel}><X size={21} color={color.muted} /></Pressable>
        </View>
        {!!unavailable && <Text accessibilityLiveRegion="polite" style={[styles.status, offline && styles.error]}>{unavailable}</Text>}
        {content()}
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.64)' },
  sheet: { width: '100%', maxWidth: 610, flexShrink: 1, paddingHorizontal: 18, paddingTop: 8, gap: 10,
    backgroundColor: color.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  handle: { alignSelf: 'center', width: 32, height: 4, backgroundColor: color.line, borderRadius: 2 },
  heading: { ...s.title, fontSize: 22 },
  grow: { flex: 1, minWidth: 0 },
  scroll: { flex: 1 },
  content: { gap: 16, paddingBottom: 6 },
  listContent: { paddingBottom: 6 },
  section: { gap: 7 },
  card: { minHeight: 56, borderRadius: 16, backgroundColor: color.raised, padding: 12 },
  quickActions: { flexDirection: 'row', gap: 8 },
  quickAction: { flex: 1, minWidth: 0, gap: 4 },
  modelIcon: { width: 38, height: 38, borderRadius: 11, justifyContent: 'center', alignItems: 'center', backgroundColor: color.panel },
  effortHeading: { flexWrap: 'wrap', gap: 5 },
  currentEffort: { color: color.white, fontWeight: '600', fontSize: 13 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, minWidth: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center',
    borderRadius: 22, backgroundColor: color.raised, borderWidth: 1, borderColor: color.line },
  chipText: { color: color.white, fontSize: 14, fontWeight: '600' },
  selected: { backgroundColor: color.ink, borderColor: color.lime, borderWidth: 1 },
  itemTitle: { color: color.white, fontSize: 16, fontWeight: '600', lineHeight: 21 },
  commandTitle: { color: color.white, fontFamily: mono, fontSize: 15, fontWeight: '600', lineHeight: 21 },
  listHeading: { ...s.label, marginTop: 10, marginBottom: 7, textTransform: 'uppercase' },
  listRow: { borderRadius: 13, minHeight: 55, marginBottom: 5, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: color.raised },
  search: { minHeight: 46, paddingHorizontal: 12, borderRadius: 14, backgroundColor: color.raised, gap: 8 },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, color: color.white, fontSize: 16 },
  searchClear: { minHeight: 44, minWidth: 36, alignItems: 'center', justifyContent: 'center' },
  args: { minHeight: 48, backgroundColor: color.raised, borderRadius: 14, color: color.white, paddingHorizontal: 12, fontSize: 16 },
  preview: { color: color.lime, backgroundColor: color.bg, padding: 14, borderRadius: 14, fontFamily: mono, fontSize: 15, lineHeight: 22 },
  status: { ...s.caption, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: color.raised, borderRadius: 12 },
  error: { color: color.red, fontSize: 14, lineHeight: 20 },
  warning: { padding: 12, borderRadius: 14, gap: 4, borderColor: color.red, borderWidth: StyleSheet.hairlineWidth },
  warningTitle: { color: color.red, fontWeight: '700', fontSize: 14 },
  accent: { color: color.lime },
  retry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  primary: { minHeight: 48, borderRadius: 24, backgroundColor: color.lime, paddingHorizontal: 12,
    flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center' },
  destructive: { backgroundColor: color.red },
});
