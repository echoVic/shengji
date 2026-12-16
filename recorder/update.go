package main

import (
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
)

// useUpdater registers MyGo's native update window. Installed builds check
// GitHub Releases in the background after launch and every four hours; the
// update archive is verified with the public key compiled from mygo.json.
func useUpdater() {
	mygo.Use(updater.New(updater.Options{Interval: 4 * time.Hour, Language: "zh-Hans"}))
	mygo.App.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
		{Label: "声记", Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleAbout},
			updater.MenuItem(),
			mygo.Separator(),
			{Role: mygo.RoleQuit},
		}},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleWindowMenu},
	}))
}
