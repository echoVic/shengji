package main

import (
	"log"

	"github.com/egoist/mygo"
)

// requestSingleInstanceLock is a seam so a test can play the second launch
// without starting a second app.
var requestSingleInstanceLock = mygo.App.RequestSingleInstanceLock

func main() {
	run()
}

// run acquires the single-instance lock before touching the vault: a second
// launch must return here without running control.Recover on the first
// instance's live session.
func run() {
	mygo.App.SetName("声记")
	if !requestSingleInstanceLock() {
		return
	}
	useUpdater()
	app, err := newApplication()
	if err != nil {
		log.Fatal("声记: ", err)
	}
	mygo.App.OnSecondInstance(func(args []string, workingDir string) {
		app.showMainWindow()
	})
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			app.showMainWindow()
		}
	})
	mygo.App.OnBeforeQuit(app.onBeforeQuit)
	mygo.App.OnQuitCanceled(func() { app.quitting.Store(false) })
	mygo.App.WhenReady(app.whenReady)
	if err := mygo.App.Run(); err != nil {
		log.Fatal("声记: ", err)
	}
}
