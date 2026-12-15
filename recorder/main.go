package main

import (
	"log"

	"github.com/egoist/mygo"
)

func main() {
	app, err := newApplication()
	if err != nil {
		log.Fatal("声记: ", err)
	}

	mygo.App.SetName("声记")
	if !mygo.App.RequestSingleInstanceLock() {
		return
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
