package hotkeys

import (
	"fmt"
	"sync"

	"shengji/recorder/internal/settings"
)

// Action identifies one recorder global shortcut.
type Action string

const (
	Idea          Action = "idea"
	ToggleMeeting Action = "toggleMeeting"
	Marker        Action = "marker"
)

var orderedActions = [...]Action{Idea, ToggleMeeting, Marker}

// Label returns the user-facing Chinese label for the action.
func (a Action) Label() string {
	switch a {
	case Idea:
		return "记灵感"
	case ToggleMeeting:
		return "开始或结束会议"
	case Marker:
		return "标重点"
	default:
		return string(a)
	}
}

// Registrar is the thin platform global-shortcut boundary used by Manager.
// The real MyGo GlobalShortcut adapter lives in the app wiring (Task 8).
type Registrar interface {
	Register(accelerator string, handler func()) error
	Unregister(accelerator string) error
}

// Manager applies hotkey settings and remembers per-action failures so the UI
// can show exactly which shortcut could not be registered.
type Manager struct {
	mu       sync.Mutex
	reg      Registrar
	handlers map[Action]func()
	current  map[Action]string
	errs     map[Action]string
}

// New returns a Manager using reg to register shortcuts and handlers to
// invoke them. Missing handlers become no-ops.
func New(reg Registrar, handlers map[Action]func()) *Manager {
	handlerCopy := make(map[Action]func(), len(handlers))
	for action, handler := range handlers {
		handlerCopy[action] = handler
	}
	return &Manager{
		reg:      reg,
		handlers: handlerCopy,
		current:  make(map[Action]string, len(orderedActions)),
		errs:     make(map[Action]string),
	}
}

// Apply unregisters every accelerator registered by the previous successful
// Apply, then registers Idea, ToggleMeeting and Marker in that order. A
// failure records a message for that action and does not stop the remaining
// registrations. The returned map is a copy.
func (m *Manager) Apply(h settings.Hotkeys) map[Action]string {
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, action := range orderedActions {
		if accelerator, ok := m.current[action]; ok {
			_ = m.reg.Unregister(accelerator)
			delete(m.current, action)
		}
	}

	for _, action := range orderedActions {
		accelerator := acceleratorFor(h, action)
		handler := m.handlers[action]
		if handler == nil {
			handler = func() {}
		}
		if err := m.reg.Register(accelerator, handler); err != nil {
			m.errs[action] = fmt.Sprintf("快捷键注册失败：%s（%s）：%v", action.Label(), accelerator, err)
			continue
		}
		delete(m.errs, action)
		m.current[action] = accelerator
	}
	return copyErrors(m.errs)
}

// Errors returns a copy of the latest per-action registration failures.
func (m *Manager) Errors() map[Action]string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return copyErrors(m.errs)
}

func copyErrors(src map[Action]string) map[Action]string {
	dst := make(map[Action]string, len(src))
	for action, message := range src {
		dst[action] = message
	}
	return dst
}

func acceleratorFor(h settings.Hotkeys, action Action) string {
	switch action {
	case Idea:
		return h.Idea
	case ToggleMeeting:
		return h.ToggleMeeting
	case Marker:
		return h.Marker
	default:
		return ""
	}
}
