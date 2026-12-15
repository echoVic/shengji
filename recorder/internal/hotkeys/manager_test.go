package hotkeys

import (
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"

	"shengji/recorder/internal/settings"
)

type fakeRegistrar struct {
	mu              sync.Mutex
	registered      map[string]func()
	conflicts       map[string]bool
	registerCalls   []string
	unregisterCalls []string
	events          []string
}

func newFakeRegistrar() *fakeRegistrar {
	return &fakeRegistrar{
		registered: make(map[string]func()),
		conflicts:  make(map[string]bool),
	}
}

func (f *fakeRegistrar) Register(accelerator string, handler func()) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.registerCalls = append(f.registerCalls, accelerator)
	f.events = append(f.events, "register:"+accelerator)
	if f.conflicts[accelerator] {
		return fmt.Errorf("accelerator %q is already in use", accelerator)
	}
	if _, exists := f.registered[accelerator]; exists {
		return fmt.Errorf("accelerator %q is already registered", accelerator)
	}
	f.registered[accelerator] = handler
	return nil
}

func (f *fakeRegistrar) Unregister(accelerator string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.unregisterCalls = append(f.unregisterCalls, accelerator)
	f.events = append(f.events, "unregister:"+accelerator)
	delete(f.registered, accelerator)
	return nil
}

func (f *fakeRegistrar) has(accelerator string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.registered[accelerator]
	return ok
}

func (f *fakeRegistrar) handler(accelerator string) func() {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.registered[accelerator]
}

func (f *fakeRegistrar) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.registered)
}

func (f *fakeRegistrar) snapshotEvents() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.events...)
}

func (f *fakeRegistrar) snapshotUnregisterCalls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.unregisterCalls...)
}

func TestApplyRegistersInOrderAndInvokesHandlers(t *testing.T) {
	reg := newFakeRegistrar()
	h := settings.Default().Hotkeys
	var invoked []Action
	handlers := map[Action]func(){
		Idea:          func() { invoked = append(invoked, Idea) },
		ToggleMeeting: func() { invoked = append(invoked, ToggleMeeting) },
		Marker:        func() { invoked = append(invoked, Marker) },
	}
	m := New(reg, handlers)
	errs := m.Apply(h)
	if len(errs) != 0 {
		t.Fatalf("Apply() errors = %v, want empty", errs)
	}
	wantOrder := []string{h.Idea, h.ToggleMeeting, h.Marker}
	if got := reg.registerCalls; !reflect.DeepEqual(got, wantOrder) {
		t.Errorf("Register order = %v, want %v", got, wantOrder)
	}
	if got := reg.count(); got != 3 {
		t.Errorf("registered accelerator count = %d, want 3", got)
	}
	for _, action := range []Action{Idea, ToggleMeeting, Marker} {
		handler := reg.handler(acceleratorForTest(h, action))
		if handler == nil {
			t.Fatalf("no handler registered for %s", action)
		}
		handler()
	}
	if want := []Action{Idea, ToggleMeeting, Marker}; !reflect.DeepEqual(invoked, want) {
		t.Errorf("invoked actions = %v, want %v", invoked, want)
	}
	if got := m.Errors(); len(got) != 0 {
		t.Errorf("Errors() = %v, want empty", got)
	}
}

func acceleratorForTest(h settings.Hotkeys, action Action) string {
	switch action {
	case Idea:
		return h.Idea
	case ToggleMeeting:
		return h.ToggleMeeting
	case Marker:
		return h.Marker
	}
	return ""
}

func TestApplyReportsConflictContinuesAndClearsOnRetry(t *testing.T) {
	reg := newFakeRegistrar()
	h := settings.Default().Hotkeys
	reg.conflicts[h.Marker] = true
	m := New(reg, nil)
	errs := m.Apply(h)
	if len(errs) != 1 {
		t.Fatalf("Apply() errors = %v, want only Marker error", errs)
	}
	msg, ok := errs[Marker]
	if !ok {
		t.Fatalf("Apply() errors missing Marker: %v", errs)
	}
	if !strings.Contains(msg, "标重点") || !strings.Contains(msg, h.Marker) {
		t.Errorf("Marker error %q must contain label 标重点 and accelerator %q", msg, h.Marker)
	}
	if _, ok := errs[Idea]; ok {
		t.Errorf("Apply() unexpectedly reported Idea error: %v", errs)
	}
	if _, ok := errs[ToggleMeeting]; ok {
		t.Errorf("Apply() unexpectedly reported ToggleMeeting error: %v", errs)
	}
	if !reg.has(h.Idea) || !reg.has(h.ToggleMeeting) {
		t.Error("successful actions were not registered")
	}
	if reg.has(h.Marker) {
		t.Error("conflicting Marker accelerator was registered")
	}

	// The returned map and Errors() must be copies.
	errs[Marker] = "mutated"
	if got := m.Errors()[Marker]; got == "mutated" {
		t.Error("mutating Apply() result changed Manager.Errors()")
	}
	delete(m.Errors(), Marker)
	if _, ok := m.Errors()[Marker]; !ok {
		t.Error("mutating Errors() result changed Manager state")
	}

	reg.conflicts[h.Marker] = false
	errs = m.Apply(h)
	if len(errs) != 0 {
		t.Fatalf("Apply() after clearing conflict = %v, want empty", errs)
	}
	if got := m.Errors(); len(got) != 0 {
		t.Errorf("Errors() after clearing conflict = %v, want empty", got)
	}
	if reg.count() != 3 {
		t.Errorf("registered count after retry = %d, want 3", reg.count())
	}
	if !reg.has(h.Marker) {
		t.Error("Marker accelerator not registered after conflict was cleared")
	}
	unregistered := reg.snapshotUnregisterCalls()
	if !contains(unregistered, h.Idea) || !contains(unregistered, h.ToggleMeeting) {
		t.Errorf("previous successful accelerators not unregistered before retry: %v", unregistered)
	}
}

func contains(values []string, want string) bool {
	for _, v := range values {
		if v == want {
			return true
		}
	}
	return false
}

func TestApplyUnregistersBeforeRegisteringInOrder(t *testing.T) {
	reg := newFakeRegistrar()
	h := settings.Default().Hotkeys
	m := New(reg, nil)
	if errs := m.Apply(h); len(errs) != 0 {
		t.Fatalf("initial Apply() errors = %v", errs)
	}
	h2 := h
	h2.Idea = "CmdOrCtrl+Alt+Shift+J"
	if errs := m.Apply(h2); len(errs) != 0 {
		t.Fatalf("second Apply() errors = %v", errs)
	}
	events := reg.snapshotEvents()
	// Events from the first call: three registers. The next round must first
	// unregister the three successful accelerators, then register in order.
	if len(events) != 9 {
		t.Fatalf("events = %v, want 9 total", events)
	}
	for i := 3; i < 6; i++ {
		if !strings.HasPrefix(events[i], "unregister:") {
			t.Errorf("event[%d] = %q, want unregister before any new register", i, events[i])
		}
	}
	wantRegisters := []string{"register:" + h2.Idea, "register:" + h2.ToggleMeeting, "register:" + h2.Marker}
	if got := events[6:]; !reflect.DeepEqual(got, wantRegisters) {
		t.Errorf("second round registers = %v, want %v", got, wantRegisters)
	}
	if reg.has(h.Idea) {
		t.Error("old Idea accelerator still registered after Apply")
	}
	if !reg.has(h2.Idea) {
		t.Error("new Idea accelerator not registered")
	}
	if reg.count() != 3 {
		t.Errorf("registered count = %d, want 3", reg.count())
	}
}

func TestRepeatedApplyDoesNotLeakRegistrations(t *testing.T) {
	reg := newFakeRegistrar()
	h := settings.Default().Hotkeys
	m := New(reg, nil)
	for i := 0; i < 4; i++ {
		if errs := m.Apply(h); len(errs) != 0 {
			t.Fatalf("Apply() #%d errors = %v", i+1, errs)
		}
	}
	if got := reg.count(); got != 3 {
		t.Errorf("registered count after repeated Apply = %d, want 3", got)
	}
	if got := len(reg.snapshotUnregisterCalls()); got != 9 {
		t.Errorf("unregister calls after four Apply = %d, want 9", got)
	}
	if got := m.Errors(); len(got) != 0 {
		t.Errorf("Errors() = %v, want empty", got)
	}
}

func TestApplyReportsEveryFailureAndClearsOnlySuccesses(t *testing.T) {
	reg := newFakeRegistrar()
	h := settings.Default().Hotkeys
	m := New(reg, nil)
	if errs := m.Apply(h); len(errs) != 0 {
		t.Fatalf("initial Apply() errors = %v", errs)
	}
	reg.conflicts[h.Idea] = true
	reg.conflicts[h.Marker] = true
	errs := m.Apply(h)
	if len(errs) != 2 {
		t.Fatalf("Apply() errors = %v, want Idea and Marker", errs)
	}
	if !strings.Contains(errs[Idea], "记灵感") || !strings.Contains(errs[Idea], h.Idea) {
		t.Errorf("Idea error %q must contain 记灵感 and %q", errs[Idea], h.Idea)
	}
	if !strings.Contains(errs[Marker], "标重点") || !strings.Contains(errs[Marker], h.Marker) {
		t.Errorf("Marker error %q must contain 标重点 and %q", errs[Marker], h.Marker)
	}
	if _, ok := errs[ToggleMeeting]; ok {
		t.Errorf("ToggleMeeting unexpectedly failed: %v", errs)
	}
	if !reg.has(h.ToggleMeeting) || reg.has(h.Idea) || reg.has(h.Marker) {
		t.Errorf("registered = %v, want only ToggleMeeting", reg.registered)
	}

	delete(reg.conflicts, h.Idea)
	errs = m.Apply(h)
	if len(errs) != 1 {
		t.Fatalf("second Apply() errors = %v, want only Marker", errs)
	}
	if _, ok := errs[Marker]; !ok {
		t.Errorf("second Apply() missing Marker error: %v", errs)
	}
	if !reg.has(h.Idea) || !reg.has(h.ToggleMeeting) || reg.has(h.Marker) {
		t.Error("second Apply() did not register both successes or registered the conflict")
	}

	delete(reg.conflicts, h.Marker)
	errs = m.Apply(h)
	if len(errs) != 0 || len(m.Errors()) != 0 {
		t.Fatalf("third Apply() errors = %v, Errors() = %v, want empty", errs, m.Errors())
	}
}

func TestApplyErrorMentionsToggleMeetingLabel(t *testing.T) {
	reg := newFakeRegistrar()
	h := settings.Default().Hotkeys
	reg.conflicts[h.ToggleMeeting] = true
	m := New(reg, nil)
	errs := m.Apply(h)
	msg := errs[ToggleMeeting]
	if !strings.Contains(msg, "开始或结束会议") || !strings.Contains(msg, h.ToggleMeeting) {
		t.Errorf("ToggleMeeting error %q must contain 开始或结束会议 and %q", msg, h.ToggleMeeting)
	}
}

func TestActionLabels(t *testing.T) {
	cases := map[Action]string{
		Idea:          "记灵感",
		ToggleMeeting: "开始或结束会议",
		Marker:        "标重点",
	}
	for action, want := range cases {
		if got := action.Label(); got != want {
			t.Errorf("%s.Label() = %q, want %q", action, got, want)
		}
	}
}
