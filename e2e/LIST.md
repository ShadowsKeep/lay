# Everything that is tried before a release

1821 lines, each done as a person does it: in a real browser with a real mouse and real keys, or in a terminal. Written by `npm run test:page -- --write`:
do not change it by hand. How it works is in [README.md](README.md).

## The files and the details of the code

`code-2.mjs`, 75 lines


### The list of files

- at first the folders and files at the top, closed, with the number of errors in them
- the arrow opens and closes a folder, and picks nothing
- a double click opens and closes a folder
- a click on a folder opens it, as in the list of files of VS Code
- a click picks: its details, its way in the path above the page, and one row marked
- a double click on a file and on a function goes to it on the code map
- folders come first, then files, both by name; a folder with one folder in it is one row
- a file opens into what is in it, in the order of the code, and something without anything inside has no arrow
- what is picked elsewhere is opened to and comes into sight
- the red number of a row opens the problems that are in it
- a file that starts something is called "entry"
- the words at a row: where it is, how many files and lines
- what was opened stays open after a look at another place and with the side bar closed
- the heading "Files" folds the list

### The list of files with the keys

- Down and Up, Home and End move, and the page stays as it was
- Right opens a folder and goes into it, Left closes it and goes out of it
- Enter and Space pick the row
- PageDown and PageUp go a page further, as in VS Code
- typing the start of a name goes to that row, as in VS Code
- the keys are where they went, also when the details of the row before come in late
- Alt+Left goes back, also with the list in use
- the row that the keys are on is told to a screen reader, and how deep each row is

### The menu of a file

- on a folder: its rows, and no "Open in Editor"
- a folder has a path to copy, as in VS Code
- on a file: its rows, and what they copy
- "Open in Editor" on a function opens the file at its line
- Show on the Code Map, Show Calls and About This open that page for it
- a right click beside the rows does not open the menu of the browser

### The details of one thing

- with nothing picked it says what to do
- a class: its kind, file, lines, numbers, how it is written and what is said above it
- "Uses" of a class counts what it builds on: its links say it uses 2
- a folder says what uses it and what it uses, and is not without links
- how a short function is written ends in no "=>"
- a hook, a component, an interface, a type and an enum say what they are
- a click on its file shows the code around it with its line marked, and again hides it
- the sign beside its file opens the editor at the line
- the three buttons under it: the map, the calls, and about it
- More Actions: the same menu as in the list, and the id to copy
- Inside: a click on what is in it picks that
- a long list inside shows the first 40, then all, and fewer again
- Problems: the first 20, all of them, and the way to the Problems page
- a problem opens to its whole text and the code, and what it is about can be picked
- a double click on a problem opens the editor at its line
- every heading folds, and stays folded for the next thing
- an outside package: who uses it, and nothing about a map that does not show it
- something that is not there says so in plain words

### The links in the details

- for each kind a heading in words, with who and where
- imports of only types, that run later, and that pass on, say so
- a click on one picks it, and a double click shows that one on the code map
- a right click on one opens the menu for that one
- "Code Lines under Links": none, the first, and all
- "All Code Lines" shows all of them, not the first five
- "Show 59 More Places" reads and shows the rest
- a place opens to the code around it, and the sign beside it opens the editor
- a right click on a place: open it, or copy where it is
- many links of one kind: the first 30, and all after a click
- code that cannot be read says so in plain words

### The details of a line of the map

- it stays there, without a blink, while a folder on the map is opened or closed
- its two ends, how many links, and where each is in the code
- "Show the Other Direction", and back
- when nothing goes the other way it says so, and the way back is still there
- an end that is clicked is picked

### How the details and the files look

- with the close sign they go, and come back with their key and their button
- in a narrower window they stand under the page: they open and close with a click on their heading
- long details can be scrolled to their end, beside the page and under it, also in a low window
- a long list of files can be scrolled to its end, also in a low window
- a very long name (a file): nothing is pushed out, and the whole name can be read
- a very long name (a function): nothing is pushed out, and the whole name can be read
- eight folders deep the name can still be read

### When something goes wrong

- while a folder is read it says so under it, and an error says what is wrong in plain words
- without any files it says so
- details that cannot be read say what is wrong, and can be asked again
- many quick clicks end at the last one
- "Show on the Code Map" shows a test too when the tests are not drawn
- the whole project has no button to show it on the map, where it has no box

## The lists of the code

`code-3.mjs`, 67 lines


### All code

- at first the functions and types, those that are used most at the top
- a click on a heading sorts by it, and again the other way round
- sorted by name, capitals and small letters go together
- on a wide screen also the kind, the exported ones and the tags
- the filter looks in the names and the files, without minding capitals
- Escape and the x in the filter empty it, and the filter stays when you come back
- Ctrl+F goes to the filter
- when nothing is found it says so
- a kind of which there is none says that, and says nothing about a name
- the menu of kinds: everything, files and folders, and one kind
- "Only inside" keeps to what is in the folder or the file that is picked, and "Show Everywhere" ends it
- a click picks a row, a double click goes to it on the map, a right click opens its menu
- the row of a right click is marked while its menu is open
- with the keys: down, up, a page, the first, the last, and Enter goes to the map
- going up with the keys keeps the row clear of the headings
- it can be scrolled to its end, and the headings stay
- in a narrow window the file name of a row can still be read
- with the usual font every heading and number has room, and the file can be seen, at any width and by whatever it is sorted
- with a wide font every heading and number has room, and the file can be seen, at any width and by whatever it is sorted
- without an answer it says what is wrong in plain words
- when lay answers again, Reload reads the table
- closing the last tab of the code goes to the Welcome page, and the project stays open

### Calls

- without anything picked it says what to do, and the arrows and folds are off or do nothing
- without anything picked its words follow the direction
- what a function calls, three steps deep, with how many were found
- "Show What Calls It" turns it round
- "Show More" on the last step starts again from there, and Back returns
- How Many Steps: more steps show more, and one step less
- functions that call each other in a circle are marked as a loop and not opened for ever
- a function that calls itself directly is not said to call nothing
- Kinds of Links: others can be added, and none says so
- Collapse All and Expand All, and the arrow of one row
- a click on a row picks it and shows the place of the call under the list, not another tree
- the code under the list: more places one by one, the editor, and closing it
- the head over the code stays where it is while the next place is read
- in a low window the marked line of the code under the list can be seen
- the row that is picked stays in sight when its code opens under the list
- "of 60": the number of places is the number there is
- with the keys: down, up, left, right, Enter
- a right click: start again from there, and the menu of every list
- a click on a file at the left shows the calls of that one
- what was picked and is folded away: "Start at" it
- a folder has no code to show: nothing under the list, and no error
- long names and a low, narrow window: nothing falls off, and the list can be scrolled

### About this

- with nothing picked it is about the whole project, and says so
- it does not list the same packages twice
- a folder: what others use of it, what it needs, and who needs it
- where it starts, in plain words, and a file that starts something
- the words for links are plain: no "1 implements" and no "1 extends"
- a list of more than 12 shows all after a click, and fewer again
- a click on a name goes to the page about that one, and Back returns
- a double click goes to it on the code map
- a right click opens the menu of that name
- a cycle goes to the page of the import cycles
- it can be scrolled to its end, and at another thing it starts at the top
- a very long name breaks and is not cut off, also in a narrow window
- something that is not there says so in plain words

### Import cycles

- every circle with its files, the largest first, and how many there are
- a circle of five files lists the way round through all five
- a click on a circle folds it, and it stays folded when you come back
- a click on a step shows the import, and picks the file
- a double click on a step goes to the code map, a right click opens its menu
- a right click on a heading does not open the menu of the browser
- the filter keeps the circles with a file of that name, and says when there is none
- with the keys: down, up, left goes to the heading and folds, right opens, Enter
- without circles it says so
- nothing is cut off at any size, and the list can be scrolled to its end

## The problems

`code-4.mjs`, 61 lines


### The page

- the bar at the left counts the same before and after the page was opened
- by file, the files with an error first, and how many there are
- every problem has its sign, its text, its rule and its line
- Group by Kind and Group by File
- a click on a file folds it, and again opens it
- a click on a problem shows its line under the list, and the file at the right
- the row that is picked stays in sight when its code opens under the list
- a double click goes to the code, as in VS Code
- the arrow keys go from one to the next, and the code and the details follow
- Left goes to the file and folds it, Right opens it and goes in, Enter goes to the code
- Right on an open file goes to its first problem
- Home, End, PageDown and PageUp
- a right click: the maps, the editor and copying
- Open in Editor in the menu opens the file at its line
- Open in Editor over the code opens the file at its line
- a problem of the System map can be shown there
- a right click on the row of a file offers something, and never the menu of the browser
- notes are not shown at first: it says how many, and "Show Notes" shows them
- a wrong rule in lay.rules.json is told once, in plain words
- a cycle of five files does not name two of them as the whole way round
- the count of the bar at the left and of the status bar are those of the page
- the list can be scrolled to its end, also with the code under it, in a low and in a narrow window
- nothing is cut off or nameless, dark, light and narrow
- without problems it says so
- without an answer it says what is wrong in plain words, and offers to read it again

### The side bar

- how bad: each can be switched off and on, with how many there are
- with all three off, it says that they are off, and not that there are no problems
- with all three off, it still says how to get them back
- the kinds: a tick takes one away, and the count beside it stays
- a kind that has only hidden notes does not say 0
- the filter: a word, two words, a word that must not be there, and how many are left out
- when the filter finds nothing it says so, and not that there are no problems
- Escape empties the filter, and Ctrl+F goes to it
- Only: inside the folder or file that is picked, and "Clear All Filters"
- Only: a folder with errors and a warning, by its kinds
- the filters stay when you go to another page and back
- in a low window every tick can be reached
- in a low window the ticks take the whole side bar before they have to be scrolled
- after a filter the marked row is the one that was picked, or none

### The panel

- Ctrl+Shift+M opens it on the problems of the whole project, with how many
- a click shows the line beside the list, and picks the code at the right
- after a change in the file the code beside the list stays, and is that of the file now
- a problem that is gone takes its code with it, which does not open by itself when the problem comes back
- a click that comes at once after the code was closed opens the code of its row
- a filter that hides the picked problem for a moment gives its code back
- the code of a problem between the parts in lay.ts is that of the file now, also when the parts stay the same
- the code of a problem between the parts in docker-compose.yml is that of the file now, also when the parts stay the same
- without --watch too the code of a problem between the parts is that of the file after Reload
- while the parts cannot be read again, the code of a problem between them stays with its line
- on the page All code a click picks its row, and a double click goes to the map
- the filter and the three signs, and "Clear Filters"
- Escape empties its filter
- the filter stays when the panel is closed and opened again
- a file that is folded in the panel stays open on the page
- its lists: a click on the name, and Left and Right
- a right click on a problem in the panel opens the same menu
- its edge can be dragged, and it keeps that height
- with the code beside it the text of a problem can still be read, also in a narrow window
- Maximize Panel Size and Restore Panel Size
- the list of the panel can be scrolled to its end, and the code beside it too
- in a low window the page above it can still be read

## The changes

`code-5.mjs`, 29 lines


### The list

- seven sections, each with how much is in it: new notes are not called broken
- what is new, changed and gone has the letter of Git
- the names of the two versions are plain words
- the signs of the problems have their colour, as in the list of problems
- the signs of the problems stand on the line of their text
- a circle that was made smaller is not called newly broken
- a click on a section folds it, and again opens it; it stays folded when you come back
- a changed function: how it was and how it is, its code, and its details
- the row that is picked stays in sight when its code opens under the list
- a new problem shows its line, a fixed one where it was
- a link that is gone shows where it was, a new one its line
- a file that is gone answers a click
- a double click goes to it on the code map
- a right click opens the menu of the code
- a right click on what is gone: its name and path can still be copied
- with the keys: down, up, left, right, Enter
- it can be scrolled to its end, also in a low and in a narrow window
- nothing is cut off or nameless, dark, light and narrow

### The side bar

- a section with how many are in it; a click goes there, also when it was folded
- the bar at the left and Ctrl+Shift+G open it

### On the map

- "Show on the Code Map" colours what is new and changed
- a closed folder with changes in it shows that, as the files of VS Code do
- under the map stands what each colour means, also of what has changed
- it can be switched off and on in the side bar
- the words at a changed box and at a line that is gone are plain

### When something goes wrong

- without an answer it says so in plain words
- while it compares it says so
- when nothing has changed it says so
- without a version to compare with it says how to start, and the line can be copied

## The code of a big project

`code-6.mjs`, 14 lines


### The map

- only so many parts are drawn, and it says how many are not
- "show 250 more" and "show all" draw them, and the line above goes
- its buttons are written as the others are: Show 250 More, Show All
- the setting for the most parts is followed
- in a low window the buttons for the zoom lie over no box
- a folder of 30 files opens in less than two seconds

### The lists

- All code goes page by page: 500 rows, Next Page and Previous Page
- another order or a filter goes back to the first page
- with the keys the last row of a page goes on to the next page
- Show What Calls It with 600 callers: all are there, and it stays quick
- Problems says what was not looked for: the types, and the packages

### The files

- a long list of files can be scrolled to its end, with the wheel and with End
- the tree can be closed again at once, with Collapse All as the list of parts has it
- the details of what 600 others use: the first ones, and how many more

## The Code map

`code.mjs`, 57 lines


### Opening and closing boxes

- at first it shows the folders and files at the top, all of them in the window
- a double click opens a folder, and again closes it
- a click on the arrow of a box opens it, and on the arrow of an open one closes it
- a file opens into its classes and functions, and a class into its methods
- a double click on something without anything inside changes nothing
- closing a folder also closes what was open inside
- "Expand One Level" opens every closed box, with the icon beside the tabs and with its command
- "Collapse All" closes every box, with the icon and with Ctrl+K Ctrl+0
- which boxes are open is kept in the address, and comes back after a reload
- it is the same map after a look at another page
- two quick double clicks on two boxes both count
- opening a box keeps the map where it is when you had moved it

### Picking

- a click picks a box, shows its details, and marks it in the list of files
- an open box is picked by its title
- a click beside the boxes takes the choice back, as on the System map
- Escape takes the choice back, as on the System map
- Back and Forward go through what was picked
- what is picked elsewhere and has no box yet lights the closed box that holds it
- a click on a line picks the link and shows its places in the code
- pointing at a box lights its links and dims the rest, and away from it that goes
- pointing at a line lights its two ends
- the words at a box and at a line are plain ones, for a person
- the red number on a box opens the problems that are in it
- the map can be reached and used with the keyboard

### Moving about

- the wheel makes it larger and smaller around the pointer, and the number follows
- it stops at the smallest and the largest size
- the map is at its place and size from the moment that it is drawn
- the buttons: Zoom In, Zoom Out and Fit to Window
- F, and "Fit to Window" beside the tabs, bring everything back
- dragging moves it, and the end of a drag picks nothing
- a hand that shakes a little still picks
- it stays fitted when the window changes its size, and not after you moved it
- "Show on the Code Map" brings the box into the window, also when the map was moved away

### The menu of a box

- a right click on a folder: what can be done with it, and it is picked
- on a file: also Open in Editor and Copy Path
- beside the boxes: what can be done with the map
- Escape closes the menu and leaves the choice

### What the map shows

- "Shown on the Map" folds, and has a box to tick for every kind of link
- a kind of link that is not ticked is not drawn, and it is kept in the address
- with every kind of link unticked no line is drawn, also after a reload
- Outside packages: a box with the packages that the code uses, with lines to them
- the frame around the packages has a name that says what it is, and answers to a click
- Tests: without the tick they are not drawn
- Parts with problems: the others are dimmed
- two boxes that use each other: a line in another colour, and the word for it
- with nothing left to draw it says why
- the settings for the start: outside packages shown, and tests left out

### When something goes wrong

- while the code is read it says so, and draws when the answer comes
- without an answer it says what is wrong in plain words, and Try again draws it
- an address with a box that is not there, or with rubbish in it, still draws the map
- something picked that is not in the project is said so, and the map stays

### How it looks

- at 1400 by 900: nothing is cut off, every button has a name, and the zoom buttons cover no box
- at 900 by 700: nothing is cut off, every button has a name, and the zoom buttons cover no box
- at 620 by 900: nothing is cut off, every button has a name, and the zoom buttons cover no box
- at 1400 by 420: nothing is cut off, every button has a name, and the zoom buttons cover no box
- a long name is not wider than its box
- the ticks of "Shown on the Map" can all be reached in a low window, and lie over nothing

## The diagram of a function

`diagram.mjs`, 38 lines


### Picking

- one click lights up what leads to a box and what it leads to, and the page stays
- the rest goes dim: boxes, lines and words
- a line that is lit goes from box to box without a hole
- another box takes its place; a click beside the boxes, and Escape, put all of it back
- a double click on a function opens its page
- a double click on a route opens its page, and on a record the page of its fields
- a double click on the function itself, or on a service, opens nothing and leaves it picked
- for a finger: the panel under the drawing has "Open"
- "+ 5 more" shows them with one click, a double click counts once, and what is picked stays picked
- the first click of a double click does not move the drawing, also when a long panel under it goes
- what is picked in a long list is let go when the list is folded: the next Escape goes back
- on the page of a route its first box, a web request, can be picked
- a box that says there is nothing cannot be picked
- the pointer on a line shows that one line, in colour, and a click on it does nothing
- a drawing that was clicked has no frame around it, here and on the Code map

### With the keys

- Tab comes to the drawing, the arrow keys go from box to box, Enter opens
- it is said aloud what is picked, and how much comes before and after it
- Space opens "+ 5 more" and does not move the page
- Space on "+ 5 more" in a high drawing leaves the box that is picked in sight
- a box that is out of sight comes into sight

### Zoom and move

- it opens so that its words can be read, from its first column
- larger, smaller and all of it: with the buttons, with = - and F, and from the tab bar
- Ctrl and the wheel make it larger around the pointer
- the wheel moves a high drawing to its end, and from there the page
- a drawing that is all in sight leaves the wheel to the page
- it is dragged with the mouse, to its last column, and nothing is picked by that
- it is not moved out of sight
- the System map keeps its own size meanwhile
- it never fills the window: the page beside it can be scrolled, and its end is reached
- with the panel at the bottom open, all of its frame and what a click shows under it are in sight
- fitted, all of it stays in sight when a long list is opened
- zoomed by hand, it keeps its size when a long list is opened

### Its lines

- the words on them cover no other words and no box: fill-numbers
- the words on them cover no other words and no box: fill-numbers with a long list
- the words on them cover no other words and no box: print-label
- the words on them cover no other words and no box: add-up
- the words are inside their frame
- the key under the drawing names only the kinds that are on it

## Right clicks, the command list and the search

`menus-2.mjs`, 44 lines


### Right click

- a part on the map: its rows
- a part on the map: what each row does
- a right click alone opens no panel, as in VS Code
- a part with parts in it folds and unfolds
- the empty map: its rows, at the edge of the window too
- a line of the map: Show Details
- a box on the Code map has a menu, as a part on the System map has
- a part in the list: its rows, and Open, Show on the Map
- a group of parts in the list has no menu of the browser either
- a file in the list: its rows, and what each does
- a file in the list can be opened in the editor and its path copied, as in every other list
- a row of All Code: its rows, Open in Editor and Copy Path
- a row of Calls: its rows, and Start Again from Here on all but the first
- a line of code in the details, and a row of About This: their rows
- a problem: its rows, and what each does
- Escape, a click beside it and another right click close the menu, and the arrows move in it
- a right click on the bars around the page never shows the menu of the browser; in a field it does

### Command list

- opens with ">" and the first row marked; the field has the focus
- is in the order of the letters, and shows the key of each
- finds by parts of words in any order, and marks what was typed
- says when nothing has that name, and Enter then does nothing
- no name says a word twice
- up and down go round, Page Down and Page Up go ten rows, and the marked row is in sight
- scrolls with the wheel to its last row
- a click runs a command; those used last come first, with the names of both groups, also after a reload
- remembers eight, and damaged memory does no harm
- has only what applies now
- Escape and a click beside it close it, and the focus goes back
- without the ">" it is the search, and with it the commands again
- is inside a narrow and low window

### Search

- opens empty with Ctrl+P, "/" and a click on the field, and says what it can do
- "Show and Run Commands" shows the commands with a click
- "Show and Run Commands" is marked, and Enter takes it
- Ctrl+P goes from the commands back to the search
- finds parts first and then code, each with its place, and marks what was typed
- opens a function, a table, an outside service and a file each on its page
- a click shows it in the preview tab, Enter keeps the tab
- says when nothing has that name
- finds "parcel-webhook" with two words, as VS Code finds a file
- takes signs, spaces around and a very long text as text
- says why when the code cannot be searched
- says that parts are still being read, and finds code meanwhile
- closed while it is still searching, it stays closed and nothing opens
- shows the last thing typed, not a late answer to an older one

## Every command, from the command list and with each of its keys: places, bars and tabs

`menus-3.mjs`, 34 lines


### Commands

- this list has all of them, with the keys that the page of the keys shows in the window of lay
- Show All Commands (Ctrl+Shift+P, F1)
- Go to Part, File or Code... (Ctrl+P, /)
- Go Back (Alt+LeftArrow, [)
- Go Forward (Alt+RightArrow, ])
- View: Show System (Ctrl+Shift+E, 1)
- View: Show Code (2)
- View: Show Problems Page (3)
- View: Show Security (4)
- View: Show Changes (Ctrl+Shift+G, 5)
- View: Show Packs (Ctrl+Shift+X)
- Go to Functions and Routes
- Go to Timers
- Go to Your Map
- Go to All Code
- Go to Calls
- Go to About This Project
- Go to Import Cycles
- Go to Connect AI
- View: Toggle Primary Side Bar Visibility (Ctrl+B)
- View: Toggle Secondary Side Bar Visibility (Ctrl+Alt+B)
- View: Toggle Panel Visibility (Ctrl+J)
- View: Toggle Maximized Panel
- View: Toggle Details
- View: Toggle Problems (Ctrl+Shift+M)
- View: Toggle Live Calls
- View: Reset Sizes of the Side Bars and the Panel
- View: Toggle Messages of the Scan
- View: Close Editor (Ctrl+F4, Ctrl+W)
- View: Close Other Editors
- View: Close All Editors (Ctrl+K Ctrl+W)
- View: Keep Editor (Ctrl+K Enter)
- View: Open Next Editor (Ctrl+PageDown)
- View: Open Previous Editor (Ctrl+PageUp)

## Keys, themes, the status bar, and inside VS Code

`menus-4.mjs`, 45 lines


### Two keys in a row

- the status bar says that the second one is waited for, and then it is gone
- a wrong second key says so, and does nothing of its own
- Escape takes the first one back, and closes nothing
- after five seconds the first one is forgotten
- the second one may be pressed with Ctrl still down, and works while something is typed

### Keys while typing

- letters, digits and signs are text in a field, and no command
- letters, digits and signs do nothing over an open box
- Shift or Caps Lock does not change a letter, and Alt does
- Ctrl+C and Ctrl+A stay with the browser
- Escape closes one thing at a time: a menu in the box, then the box, and then nothing more

### One over the other

- the command list and the list of themes take the place of the Settings
- Ctrl+, from the command list closes the list
- Ctrl+K Ctrl+S from the search closes the search
- with the Settings open, Ctrl+W does not close a tab behind them
- with the Settings open, Ctrl+B and Ctrl+J do not change the window behind them

### Keyboard Shortcuts

- commands with keys come first, each half in the order of the letters
- finds by name, by key and by id, says when nothing is found, and the x empties the field
- a wide key is drawn key by key, and two keys of one command with "or"
- every letter is shown as a capital, as VS Code writes them
- scrolls to its last row, also in a low window, and stays inside a narrow one
- Maximize, Restore and the x; a click beside the box closes it; the Tab key stays in it

### Themes

- the list has the three, a tick at the one that is on, and shows each while it is marked
- Enter and a click take it, and it is there after a reload
- a click beside the list goes back to the old one
- Ctrl+K Ctrl+T a second time, and then Escape, goes back to the old one
- a theme that is found by its name is shown, as one that is marked with the arrows
- says when no theme has that name
- "Same as the Computer" follows the computer at once, and a chosen one does not
- every text around the page, in a menu and in the Settings can be read in both themes

### Status bar

- its items, in their order, each with a text that says more under the mouse
- a click on the problems opens and closes their list; on the packs, the Packs page; on Reload, it asks again
- a text that is no button does not look like one
- nothing wrong, no messages, everything installed: then it says just that
- how old the scan is, in words, and the name of what was scanned
- parts that are being read, that could not be read, and old ones
- counts the problems of the parts also when the parts were read after a page about code was opened
- a new scan that failed: "Not updated", with the reason
- a scan that cannot be loaded: it says so, and a click tries again
- watching a folder; then the server stops: "Offline", what was there stays, and the menus work
- in a narrow window it leaves out what has no room, whole items only, and the Tab key passes them

### The one row inside VS Code

- its menu has the places with their keys, and the rest beside it
- its menu: each row does what it says
- leaves the keys of VS Code alone, and has its own
- has the look of VS Code, and the settings say so instead of a choice
- says the one thing that matters most, back and forward work, and it fits in a small panel

## Settings

`menus-5.mjs`, 39 lines


### Settings

- all of them, in their groups, each with a text; the desktop app has one more
- Color Theme: at once, and after a reload
- Start Page: which map a new window starts with
- Editor: Enable Preview off gives every page a tab of its own
- Panel: Open On Pick off leaves the panel closed
- System Map: Start View
- System Map: Hide Worked Out Links, and Show Key
- System Map: Hide Worked Out Links works on the map that is open, as Show Key does
- Code Map: Show Outside Packages, Hide Tests and Most Parts: at once, and in a new window
- Code Map: Most Parts of 1 draws less, and says so
- a link to the Code map keeps the settings it starts with
- Live: Enabled off takes the traffic away, and Time Window is kept
- damaged memory, and values that make no sense, count as nothing

### The field for a number

- takes whole numbers in every writing, and saves them
- says what is wrong, and does not save it
- keeps what was typed beside the message
- can be emptied key by key, and typed anew

### The gear of a setting

- its menu: reset, copy the id, copy as JSON
- every kind of setting is reset
- is seen whole, and a click on its middle opens the menu
- its menu is seen whole at the first setting
- its menu is seen whole at the last setting

### Finding a setting

- by its name first, then by its text; words in any order; says how many
- every setting is found by its own name
- nothing found says so; the x and Escape empty the field, and a second Escape closes the box
- the filter: Modified shows what was changed, Setting ID one by its id
- after "Setting ID..." the focus is in the field, to type the id
- the groups at the left count what was found
- Ctrl+F goes to the search

### The groups at the left

- a click goes to the group, and marks it
- a click on one of the last groups marks that one
- no name is there twice
- a group folds and unfolds, and the mark follows the wheel

### The box of the settings

- its buttons: the keys, copy the changed ones, a tab, larger, close
- Move into a Tab: the same page there, also after a reload
- a click beside it closes it, one in it does not; after Escape the focus is back where it was
- Tab and Shift+Tab stay in it
- fits a narrow window and a low one, and scrolls to the last setting
- two windows: a setting that is changed in one is there in the other after a reload

## Every command, from the command list and with each of its keys: settings, maps, folders and help

`menus-6.mjs`, 49 lines


### Commands

- Preferences: Open Settings (Ctrl+,)
- Preferences: Open Keyboard Shortcuts (Ctrl+K Ctrl+S)
- Preferences: Color Theme (Ctrl+K Ctrl+T)
- Preferences: Toggle between Light/Dark Themes
- Preferences: Toggle Preview Editors
- Map: Fit to Window (F)
- Map: Zoom In (=, +)
- Map: Zoom Out (-)
- Find (Ctrl+F)
- Find Next (F3)
- Find Previous (Shift+F3)
- Map: Show Every Part
- Map: Show Overview
- Map: Expand All (Ctrl+K Ctrl+J)
- Map: Collapse All (Ctrl+K Ctrl+0)
- Map: Expand One Level
- Map: Fold as at the Start
- Map: Show Only Parts with Problems
- Map: Hide Worked Out Links
- Map: Clear All Filters
- Live: Toggle Live Traffic
- lay: Reload
- File: Open Folder... (Ctrl+K Ctrl+O)
- File: Open Folder with a Settings File...
- File: Open Recent... (Ctrl+R)
- File: Scan Again
- File: Open in Browser
- File: Close Folder (Ctrl+K F)
- File: Exit
- Help: Welcome
- Help: Keyboard Shortcuts Reference
- Help: Guide on GitHub
- View: Focus Application Menu (F10, Alt+F10)

### Keys for the row of menus

- F10 goes to File, a letter opens its menu, and Escape twice goes back to the page
- Alt alone goes to File and back in the window of lay, and not after Alt with another key

### What is named

- no key that a browser keeps for itself, in a browser
- these keys, in the window of lay
- Expand One Level in View on the Code map, and Expand All on the System map
- a page has the same name in Go and at its tab

### Things that lie over each other

- the messages of the scan leave the icon bar free, and say no path twice
- what the lines mean leaves the zoom buttons free

### Commands on other pages

- Fit to Window and Collapse All on the Code map
- Find goes to the filter of All Code, and of the Problems page, whose side bar comes back for it
- Find on Import Cycles without cycles does not hide the side bar
- Find on the Code map opens something of lay, as on the System map
- Show Code goes back to the tab of the place that was used last, and a second time to its map
- Toggle Problems on a page about code opens and closes them, one press each
- Toggle Details on a page about code shows the details
- Toggle Secondary Side Bar shows and hides the details in a window of 900 too

## Menus: every item, and moving in them

`menus.mjs`, 49 lines


### Menus

- File in a browser: its rows, and Preferences and Theme beside it
- View: its rows, and Appearance beside it
- Go and Help: their rows, with a tick at the page that is shown
- View on a page about code: what belongs to the System map is off
- View > Appearance shows no tick at a second side bar that the page does not have
- with every tab closed, what needs a page is off
- File > Reload asks the server again
- File > Preferences: Settings, Packs, Keyboard Shortcuts, and each theme
- File > Close Editor and Close All Editors: after the last tab comes Welcome
- View: each place
- View > Details, Problems and Live Calls open the panel with their list, and close it again
- View > Details on a page about code shows the details, not the problems
- View > Messages of the Scan opens them; with the keys it has a tick then, and closes them
- View > Messages of the Scan closes them with the mouse too
- View > Fit to Window, Collapse All, Expand All, Show Overview and Show Every Part change the map
- View > Appearance: the bars, the sizes and the themes
- View > Appearance > Reset Sizes leaves an open panel open
- Go: Back, Forward, and each page
- Go > Go to Part, File or Code, and Find on the Map
- Go calls it "Find on the Map" only where there is a map
- Help: Welcome, Show All Commands, Keyboard Shortcuts Reference, Connect AI
- Help > Guide on GitHub is a link in a tab of its own, and the version cannot be picked

### Menus of the desktop app

- File: its rows, and the folders that were open
- File: each row asks the window for what it says
- Open Recent is off while no folder was open before
- Open Recent with thirty folders is inside a window of 1400 by 900
- Open Recent with thirty folders is inside a low window, or scrolls
- Open Recent with long names can be read in a narrow window

### Moving in a menu

- a click opens it, a second click on its name closes it, a click beside it closes it
- with one open, the mouse opens the next one
- left and right go round the menus, open or not
- up and down go round the rows and pass the ones that are off; Home and End
- a letter goes to the next row that starts with it
- Enter and Space do what the row says, and Escape gives the focus back
- a menu in a menu: right opens it, left and Escape go back one step
- the mouse opens a menu in a menu, and another row closes it
- only one row is marked, also when the mouse is on another than the keys
- after the mouse, the arrow keys go on from the row it is on
- a row that is off does nothing, and the menu stays
- keys of the page do nothing while a menu is open
- a double click on a name leaves no menu behind, and one on a row does it once
- every menu is inside a narrow window
- View is inside a low window, or scrolls to its last row
- File, Go and Help are inside a low window

### The wheel and "..."

- the wheel: its rows, inside a low window too
- the wheel: each row does what it says
- "More Actions..." on the System map: its rows and what they do
- "More Actions...": Live Traffic, Enable Preview Editors and Close All
- "More Actions..." on the other pages has Close All and Enable Preview Editors, and stays inside a narrow window

## What is left: odd names, odd files, Git folders, another project behind the address

`rest-2.mjs`, 43 lines


### Odd names in the page

- the name of the project is whole: in the search field, on Welcome and in the path
- src/a#b.ts: is in the list, its details open, its code is read, and its address opens it again
- src/50%.ts: is in the list, its details open, its code is read, and its address opens it again
- src/a&b=c.ts: is in the list, its details open, its code is read, and its address opens it again
- src/one, two.ts: is in the list, its details open, its code is read, and its address opens it again
- src/plus+one.ts: is in the list, its details open, its code is read, and its address opens it again
- src/it's.ts: is in the list, its details open, its code is read, and its address opens it again
- src/$money.ts: is in the list, its details open, its code is read, and its address opens it again
- src/[id]/page (old).ts: is in the list, its details open, its code is read, and its address opens it again
- src/größe/straße.ts: is in the list, its details open, its code is read, and its address opens it again
- src/日本/名前.ts: is in the list, its details open, its code is read, and its address opens it again
- the search finds each by its name, and Enter opens it
- src/a#b.ts: "Open in Editor" gives the editor an address that is that file
- src/50%.ts: "Open in Editor" gives the editor an address that is that file
- src/größe/straße.ts: "Open in Editor" gives the editor an address that is that file
- src/[id]/page (old).ts: "Open in Editor" gives the editor an address that is that file
- on the Code map their boxes can be opened and picked, and the address keeps what is open
- Calls and About This work for a name with a # and one in another script

### Odd texts in the page

- an empty file and one with only a comment have details, and say what is in them
- lines that end as on Windows: the place and the text of a function are right, without a sign too many
- a file with a mark at its start, and one in UTF-16: the functions in them are found and their code is read
- a line of 200,000 signs does not break the page: the code is there, it scrolls in its own box, and the page stays quick
- a picture that is called .ts, and a folder that is called .ts, break nothing

### Files as Windows writes them: a mark at the start (BOM)

- package.json: the name, the packages and the folders of a workspace are known all the same
- tsconfig.json, lay.config.json and lay.rules.json are read
- docker-compose.yml, .env.example and lay.ts are read
- a kit file is taken

### The commands that only lay's own window without a folder has

- "View: Toggle Output" opens the output under the page, and closes it again; Ctrl+Shift+U too
- "Packs: Import a Kit..." and "Packs: Save a Kit from a Folder..." open their page once, however often
- Shift+F10 on a folder of Recent opens the menu of that folder

### Shapes of a Git folder

- a second working tree of the same repository has its own changes
- a project that is a folder of a bigger repository is compared for itself
- a repository without a commit yet: a sentence that says so
- a new file that Git does not know yet, one that is taken away and one with another name are all seen
- names with signs and in another script are compared under their own name
- only the ends of the lines are other (Windows and Linux): nothing changed
- a repository inside the project (a submodule) does not stop it
- a commit without a branch (detached) and a tag are something to compare with

### lay serve once more

- /api/diff?none=1 without --diff says null and no error: the page asks it to know if there is one
- another project at the same address: its own Welcome or map, and none of the tabs of the one before
- --host 0.0.0.0 answers on this computer too, and prints an address that can be opened
- a page of lay that is not there (LAY_UI_DIR on an empty folder) is told, and the answers still come
- the folder of the project is taken away while lay serves it: a sentence, no crash, and it answers again when it is back

## What is left: Welcome, addresses, saved things, answers that are late, wrong or in part, menu key, touch, copying

`rest.mjs`, 153 lines


### Welcome of an open project

- "Open Now" names the project with its parts and links, and goes back to its map
- of a project without parts "Open Now" goes to the Code map, and does not count what is not there
- one part and one link are said so
- "Read the Guide" opens the guide outside lay, and the page stays
- "Add a Language or Framework" opens Packs, "Connect an AI Assistant" its page
- five other folders are listed, "More..." has all of them in the box at the top
- the folder that is open is not among the others, however its path is written
- beside the name of a folder stands where it is, and on hover the whole path
- a very long folder name stays inside its column, also in a narrow window
- a folder that is opened meanwhile in the app comes into the list at once
- "Show welcome page on startup" is saved both ways, and is the setting Startup Editor
- the tick of "Show welcome page on startup" can be reached with Tab and set with Space
- is there while the parts are still being read, and its card then has their number

### The empty window, after Welcome itself is closed

- in the app: its rows, each with its key
- in a browser there is no "Close Folder"
- "Show the Code Map" does what it says
- "Welcome" does what it says
- "Go to Part, File or Code" does what it says
- "Show All Commands" does what it says
- the panel, the side bar and the status bar still work, and the row of the path is empty
- 1400 x 900: all of it can be read
- 620 x 700: all of it can be read
- 900 x 420: all of it can be read
- 400 x 270: all of it can be read

### Addresses

- one that names no page opens the map that it is about
- names of pages that are not there open the nearest one, or the usual one
- with rubbish in it opens the page that it names, and picks nothing
- a part, a record or a pack that is not there: the page says so, and offers a way on
- that is changed by hand while the page is open goes there, and Back comes from there
- is the same again when it is opened in another window: page, choice, open folders and boxes

### What was saved before

- the sizes, the theme and the time window of version 0.5.1 still count
- tabs that were damaged (no JSON) count as none: the window starts as new
- tabs that were damaged (another shape) count as none: the window starts as new
- tabs that were damaged (tabs that are none) count as none: the window starts as new
- tabs that were damaged (tabs of another project) count as none: the window starts as new
- of tabs that are there twice, or two in italics, only one comes back
- sizes that make no sense count as nothing
- a browser that keeps nothing (its storage is off): every page opens, and settings count until a reload
- two hundred steps later Back still goes one step at a time

### Answers of the server that are late, wrong or empty

- Details: the other places of a link could not be read: it says why, and they can be asked for again
- Details: while they are being read it says so, and the button is away
- Details: of code that is new while the files are read again it says that it is not known yet
- Details: a signature and a description are whole, and "Show the code" turns into "Hide the code"
- Details: a line that is not on the map with what is shown now says so
- Details: more links than are listed: it says how many there are
- table: while it is read the page says so, and then shows it
- table: an answer that says what is wrong is shown, and Reload asks again
- flow: while it is read the page says so, and then shows it
- flow: an answer that says what is wrong is shown, and Reload asks again
- summary: while it is read the page says so, and then shows it
- summary: an answer that says what is wrong is shown, and Reload asks again
- cycles: while it is read the page says so, and then shows it
- cycles: an answer that says what is wrong is shown, and Reload asks again
- Files: the list could not be read: it says why, and Reload asks again
- Files: and it says so once, not in two rows
- Files: a folder that could not be read is read when it is closed and opened again
- Problems: when only those in the code could not be read the page says so, and does not count the rest as all there is
- Problems: while those in the code are still being read the page says so
- Problems: when only those between the parts could not be read the page says so, and does not count the rest as all there is
- Problems: while those between the parts are still being read the page says so
- Problems: more were found than are listed: it says how many, in the page and in the panel
- Problems: types that were checked and packages that are not installed: only what is missing is said
- Search: Enter right after another word was typed does not open what was found for the word before
- Search: a click on a row that is found with a slow answer still opens that row

### The pages about the parts, of code that is read only in part

- a function whose fields are not read: the note under the drawing, "(whole record)" and why in the list
- and the words on the lines of its drawing do not lie over the boxes
- a function with a call that could not be followed says which
- a function with two calls that could not be followed says which
- a function that nothing starts and that does nothing: a sentence under each heading, and no empty drawing
- a write with fields that are only known when it runs says so
- a click on a function without a known place says that there is no code line, and it can be closed
- Fields: who touches a record without naming a field stands under the table
- Timers: a function that reads and writes nothing says "none found"
- Your map: a lay.ts that cannot be loaded is the first row, with the reason
- Your map: a project with no links at all says so
- Your map: a project with only links of structure says so
- a link without a place in the code says so in its details
- the list of parts of a large project has the parts of no app under "Not in an app"

### When the maps cannot be drawn as usual

- the Code map: where the browser allows no worker the page places the boxes itself, and says nothing
- the System map: while the boxes are placed a line runs, and other pages can be opened
- the System map: when they cannot be placed they stand in rows, all in sight, and a plain sentence says so
- the Code map: while the boxes are placed a line runs, and other pages can be opened
- the Code map: when they cannot be placed they stand in rows, all in sight, and a plain sentence says so

### Every kind and every number has plain words

- Problems: each kind that lay finds has a name of its own, without dashes, in the list of kinds
- Problems: a kind of a pack that lay does not know is written as words
- Calls: with every kind of link and nothing found it says so

### The System map while its parts are read, and what its overview seldom has to say

- "Shown on the Map", while the parts are still read: it says that, not "Open the map", which is open
- "Shown on the Map", while the parts could not be read: it says that, not "Open the map", which is open
- Packs: when they could not be read the side bar says so, and is not empty
- three addresses that are held in settings are one box, and a click lists them
- one of them says that its address is held in a setting
- an app that calls nobody: "no calls or triggers" in the list, and a sentence in its details
- an app that only shares records with another: one box that opens and folds, and a part of its own in the details
- an app that an outside service calls: "Outside senders", with who and what
- a record type that no app touches says so among those of the platform

### The menu of a row with the keyboard (Shift+F10)

- in the list of files: that of the marked row, beside that row
- in the list of parts: that of the marked row
- in the list of problems: that of the marked row
- in Calls: that of the marked row
- in All code: that of the marked row
- on a tab: that of the tab, and after Escape the focus is on the tab again
- on a part that is picked on the System map: that of the part
- the menu is used with the keys only: arrows, Enter, and the focus is back in the list
- the same in a browser that has no right click for these keys, as on a Mac: a row, a tab and a part
- the menu key does the same, and both open it once: closed is closed
- in a field the browser's own menu stays, with Paste in it, also in the search with its rows
- with something picked on both maps it is that of the map that is shown

### A page that is read while the person does something else

- Functions and routes: it leaves an open menu alone
- the page of a function: it leaves an open menu alone
- a search that is open keeps the focus when Functions and routes is read
- the list of problems keeps the arrow keys when Functions and routes is read

### A page that the person opens has the focus

- Functions and routes, from the menu Go
- Functions and routes, from the menu Go, also when it has to be read first
- Functions and routes, from the search, with the caret in a filter before
- Functions and routes, from the search, with the caret in a filter before, also when it has to be read first
- Functions and routes, from the side bar
- Functions and routes, from the side bar, also when it has to be read first
- Functions and routes, from the find field of the System map
- Functions and routes, after a click on its row while it is read
- Functions and routes, after a click on its tab while it is read
- Functions and routes, after a click on the page itself while it is read
- Functions and routes, after a page whose function is gone
- a page that waits, or whose function is gone, takes nothing when another tab is closed or its own is kept
- a search that is opened before the saved tabs are back keeps the focus
- a function that is gone for one scan does not take the focus when it is back
- the page of a function, from Go > Back: Escape goes back from it

### The keys of a Mac

- Option with an arrow goes a word further in a field, and a page back outside of it
- Option alone does not go to the menus in lay's window
- Cmd+Option+B hides the details, though Option makes another sign of the B

### A person who is faster than the computer

- a key that is pressed the moment the window is drawn is not lost
- Search: what is typed at once comes in its field, and closed the focus is back where it was
- Find on the map: what is typed at once comes in its field
- Settings: what is typed at once comes in its field, and closed the focus is back where it was
- Keyboard Shortcuts: what is typed at once comes in its field, and closed the focus is back where it was
- Next Place pressed the moment the code is drawn goes to the second place, and stays there

### A screen that is touched

- the Code map moves with one finger
- two fingers that part zoom the Code map
- the System map moves with one finger
- two fingers that part zoom the System map
- a touch opens a menu, a tab and a row, and a list scrolls

### Copying

- the button says "Copied" and soon "Copy" again
- a page that may not use the clipboard copies all the same, and the focus stays on the button
- when nothing can be copied it says so
- a row of a menu that could not copy says so too
- every text on Connect AI has a button of its own that copies exactly that text

### The Details in the panel, on other pages than the map

- on the page of a function they are about that function
- on the page of the fields of a record they are about that record
- a part in them is a way to the map, with that part picked
- of a part that is gone they say that nothing is known about it
- on Timers the panel says where details come from, or has no such tab
- on Your map the panel says where details come from, or has no such tab
- on Packs the panel says where details come from, or has no such tab
- on Connect AI the panel says where details come from, or has no such tab

## Security: known problems of installed packages

`security.mjs`, 41 lines


### The place

- its icon opens the overview; before a check it has no number, and nothing was sent
- the key 4 and View, Security open it too
- the number on the icon is that of the packages, on every page of lay, and goes down with a snooze

### The question

- says who gets what, and nothing is sent before its button
- its button sends names and versions only, shows that it is checking, and then what was found
- Ask online leads to it when it is off: the box stays empty until the yes
- that changed after it was read sends nothing, says so and shows the new one
- that changes while it is read is shown at once, and the first press is still the answer to the old one
- that changes after a press that did not work, or after a refusal, has to be read again before a press counts
- is answered once by a double click: the second click is no answer to what came after the first
- after a yes of lay 0.6 it asks for the check once a day alone, and No is remembered

### What was found

- the side bar, the overview, a terminal and the AI tool have the same packages, in the same order, with the same words
- a click opens a package in the tab that is taken over, a double click keeps it, and Overview and the path lead back
- a package has its problems with a rating in words, a link for each, the other numbers and the version that fixes all
- the place in the lockfile opens under the page, and closes
- what is not checked is there with its reason, and a long list opens
- with nothing found it says "None known" with the date, and the word safe is nowhere
- an address leads to a package, and one that lay does not know says so and leads back

### What changes

- a new problem has NEW on it after Check Now, in both lists, on its page and in the first lines
- a package that is updated goes to Gone by itself, with the reason, and its page says so
- a lockfile that changes is noticed on an open page also without --watch
- a service that does not answer is named, what it said before stays, and nothing says that there is nothing
- a check made in a terminal shows on the open page

### Snooze

- with a day and a reason puts a package aside; End Snooze brings it back; the focus stays on the button
- what is typed at once comes in the reason
- needs a reason and a day from tomorrow to a year ahead; Escape and Cancel close it and keep nothing
- is refused when something new is known about the package since it was read, and says so
- puts aside only what was known when its form was opened, and a refusal stays with its package
- that did not work is no answer to what came after it
- is not there for a package with malicious code

### The switches

- Check once a day is remembered
- Ask online off keeps the rows, says that asking is off, and nothing can be sent until the next yes
- Security: Check Now is in the list of commands, once there is a yes
- Security: Check Now from the list of commands goes to the overview, which says why nothing was sent

### What stands in the way

- a mistake in the settings is named, nothing can be sent, and the last answers stay
- while lay listens on the network every button is off, and the page says why
- without a lockfile it says that nothing was checked, and asks nothing
- an answer that does not come shows why, and Try Again asks again

### How it looks

- no button is without a name, and no text is cut off that has no other way to be read, wide and narrow
- the arrow keys, Home and End go from package to package, in the side bar and in the overview, also past a title
- everything is reached with the Tab key, and Enter opens a package

## lay's own window: packs, kits, Connect AI and notices

`start-2.mjs`, 64 lines


### Packs in the side bar

- are in groups with their number, version and what they are for
- a group folds and unfolds
- the search finds them by name and by what they are for, and says when there are none
- Escape empties the search, as in the packs of a project
- Clear gives the focus back to the field
- the search stays when another place is shown for a moment
- while they are read it says so
- packs that cannot be read are said, and the note about reading goes away
- what is wrong with a kit on this computer stands above the groups
- a click opens the page of a pack in one tab, a double click keeps it
- Add takes a kit from the library, and opens its page
- no to the question of the app adds nothing
- Add that is refused says why, and can be tried again
- Update stands at a kit that the library has another version of
- "More Actions..." imports a kit, saves one, and reads the list again
- the menu of "More Actions..." is as wide as its rows, and inside the window
- a long list and long names: it scrolls, and the buttons stay in sight
- in a narrow window it lies over the page, and a click beside it closes it

### The page of a kit

- says what is in it, what its packs may do, and the settings it changes
- Show Code and Hide Code: the code can be read before it is allowed
- signs in the code that cannot be seen are written out
- code that cannot be read is said, and the button stays "Show Code"
- long code scrolls in its own box
- Allow Code... asks the app with the code that was shown, and Switch Off takes it back
- no to the question of the app leaves the code off
- says of each pack when it is not loaded
- Remove... takes it away, and its page says that it is gone
- no to Remove... leaves it
- of the library: what is in it, and Add
- with a newer version in the library has Update...
- of a pack that comes with lay says so
- in a narrow and low window everything can be read

### Import a kit

- asks for the file at once, and shows what is in it before anything is added
- Import adds it, and its page takes the place of this one
- no to the question of the app adds nothing
- Import that is refused says why, and the page stays
- says when it takes the place of a kit with the same name
- no file chosen: the page says what a kit is, and asks again
- a file that is no kit is refused with the reason
- "Choose Another File..." shows the other one; none chosen leaves nothing to import
- "Import a Kit..." once more, while its page is open, asks for a file again
- long code in a kit scrolls, and the page has room for it when it is narrow

### Save a kit

- has the folders, a name and the choice to take the settings along
- Save... makes the file of the chosen folder, and says where it is
- Enter in the name saves too
- a name of only spaces cannot be saved
- a name that is not allowed is said, and "Saved" of the time before is gone
- without a folder that was opened before it says what to do
- a folder that is not there any more is not offered
- what was typed is still there after a look at another page
- in a narrow window the form fits

### Connect AI

- has the line for Claude Code and the text for other tools, and each can be copied
- the icon is marked while its page is open
- "Save the Skill File..." says where it is; no leaves the page as it was
- a file that cannot be saved is said
- when the lines cannot be made the page says so in their place
- a long line can be read whole, also in a narrow and low window

### What went wrong, at the bottom right

- each stays until its x is clicked
- the same thing twice is said once, and again after it was closed
- a long one scrolls and stays in the window, above the status bar
- many at once can all be reached and closed

### A folder dropped on the window

- while it is held over the window it says what will happen
- dropped, it goes away, and the folder is on its way
- a file that is dropped is answered: only folders can be opened

## lay's own window: side bar, panel, menus, keys and settings

`start-3.mjs`, 42 lines


### Side bar

- each place says that no folder is open, and what it would have
- Open Folder asks the app, Open Recent lists the folders
- without folders opened before there is only Open Folder
- "No Folder Opened" folds and unfolds
- a click on the place that is shown hides the side bar, and one more brings it back
- its edge can be dragged, and a double click gives the first size back
- the places and Connect AI have their keys on hover, and the keys work

### Panel

- is closed at first, and has two lists: Problems and Output
- the counts in the status bar open it at the problems, and close it again
- Ctrl+Shift+M and Ctrl+Shift+U show the problems and the output, and hide them when pressed again
- it can fill the place of the page, and be hidden
- its edge can be dragged up and down
- the arrow keys go from Problems to Output, as in the panel of a project
- what lay said is still in the output after the folder was left
- a very long line in the output is read whole

### Menus

- File has what works without a folder, and the rest is off
- File > Open Recent lists the folders with their whole path, and opens one
- File > Open Recent is off when no folder was opened before
- File > Exit and the three buttons of the window ask the app
- a window with a title bar of its own has no such buttons
- View has the places, Problems and Output, and nothing about a map
- Go has back, forward and the search; what needs a folder is off
- Go names what the search finds here: folders, not parts and code
- Help > Welcome and Help > Connect AI open their pages
- the tabs have their menus: Close, Close Others, Close All, Keep Open

### The box at the top

- finds the folders opened before, by name and by path
- says when nothing is found, and Escape closes it
- has only commands that do something without a folder
- every one of those commands can be run, and none goes wrong

### Settings and keys

- the menu in the search field of Settings is as wide as its rows, and inside the window
- Settings has the startup page, which is only for this window, and it does what it says
- light and dark: chosen here, it is also so after a new start
- follows the computer from dark to light while it is open
- what was saved on the page of a project comes along when the window comes back here
- Keyboard Shortcuts lists the keys that work here
- Ctrl+K waits for a second key and says so, and a wrong one is said too
- the wheel at the bottom left has the settings, the packs, the keys, the theme and the guide
- Back and Forward go through the pages that were open

### The window

- the smallest it can be: every place and button is in it
- the smallest it can be: no button lies over another
- a right click does not open the menu of a browser
- without an answer of the app the page stays as it is

## Live traffic

`start-4.mjs`, 38 lines


### The list of calls

- one row for each call, the newest first: when, what, by whom, how it ended and how long it took
- a call that failed has another colour, and the hover says all of a call
- a click on a call shows it in the map or in the details, as every other row of a list does something
- the arrow keys go through the calls, and a call without a place says why
- the filter looks at the program, the address, the status and the error, and says when nothing is left
- Escape empties the filter, as in the other fields that filter a list
- "unmatched" shows what could not be placed on the map, with why and how long ago
- "unmatched" names the function that lay does not know
- the choices that are on are said to be on: the time, the list, traffic or tests
- the time window goes for the counts and for the list
- the map stays as it is while the traffic of another time window is on its way
- the time window is kept, also after a reload
- after a reload the panel is still at Live Calls
- new calls come by themselves; what somebody scrolled to stays in sight
- Pause holds the picture and says of when it is; Resume brings what came meanwhile
- who sends is counted, and named on hover with when it was last heard
- off and on again: the box, the text and the map
- it can all be used in a narrow and in a low window
- in a low window the map keeps room beside it

### Live tests

- what is marked live in lay.ts, each with how it went, why, and where it is written
- says when it was last seen as a time of this computer, as everywhere else
- a result leads to its line on the map, with the mouse and with Enter
- a result leads to the map from another page too
- "problems only" leaves what needs a look
- "problems only" says so when there are none
- a failed live test is counted on the button that leads to it

### On the map and in the details

- a line that was used, one that failed, one only seen in traffic and one that cannot be seen look different
- the key of the map shows "Live traffic" with another line than "Seen in the code"
- a function that ran has how often on its box, with the errors; the hover says it in words
- what is on such a box can be read, dark and light, and stays inside its pill
- the details of a line that was used: calls, errors, how fast, by whom, and the statuses
- a line that only the traffic knows says that no code explains it, and its ends can be gone to
- a part that only the traffic knows says so too
- a call that was seen in the traffic is not called "worked out"
- nothing goes wrong behind the scenes when such a part is picked
- the details of a function: runs, errors, and what could be seen of it
- a line that nothing went over: "silent" only when it would have been seen, else "not observable" with why
- a program that is watched and does nothing makes its lines silent

## Following the files

`start-5.mjs`, 21 lines


### Following the files

- the status bar says that the folder is watched, and what that means
- a new file comes in by itself, and lights up for a moment
- a folder that is closed over the change lights up in its place
- a function that gets another name has that name in the files and in the search
- what is unfolded, picked and typed stays when a file changes
- a file that is removed goes, and the page that was at it says so
- a file that was unfolded and is removed is not asked for any more
- a new mistake is counted and listed, and gone when it is repaired
- a new service comes onto the map and goes from it, and the count in the status bar follows
- what is picked on the map stays picked when a part comes in
- your map follows lay.ts: a new link is tested at once
- a settings file that was saved half way: its parts do not go without a word
- a file that is no code and no settings changes nothing
- many saves in a row end at the last one
- the last tab leads to Welcome here too, and a file that changes then opens nothing
- lay stops and starts again: "Offline", then everything as it is now, without a reload
- "Offline" is in sight in a narrow window too
- another folder comes to the same address: the page starts over with that one
- opened while the parts are still being read: the problems in them are counted when they are there
- in a narrow window the page follows and nothing is cut off
- in a low window the page follows and nothing is cut off

## Live traffic: little, much or nothing

`start-6.mjs`, 9 lines


### When little, much or nothing comes in

- before the first call it says how to begin, with a command that works in every shell
- live tests without a lay.ts, and with one that marks nothing, say what to do
- a real program with the collector of lay in it: its calls come in by themselves
- very many calls: the list stays quick, and its end can be reached
- a very long address is cut off with dots, and whole on hover
- when lay is stopped it says so in plain words and keeps what was there
- when lay is stopped it says what is wrong by itself, without a click
- when only the stream is cut, the calls still come: they are asked for every few seconds
- a lay that does not serve live traffic says that

## Connect AI in a project

`start-7.mjs`, 12 lines


### Connect AI

- is opened by its icon, the Help menu and a command
- has three ways, each with its lines and what to do with them
- every Copy copies its own lines, all of them and nothing more, and says "Copied"
- "Copied" is "Copy" again after a moment, and the button does not change its size
- a second click while it says "Copied" copies again and keeps saying it
- when the clipboard is closed to the page it says "Could not copy"
- the keyboard gets to each Copy, and Enter copies
- in the app the lines can be used as they are, as on the same page without a folder
- large and dark: all of it can be read and reached
- narrow and light: all of it can be read and reached
- low and dark: all of it can be read and reached
- small and light: all of it can be read and reached

## lay's own window: Welcome, and opening a folder

`start.mjs`, 51 lines


### Welcome

- comes when the window opens, with the ways to start, the folders opened before and the last scans
- "Open Folder..." and "Open Folder with a Settings File..." ask the app for a folder
- "Import a Kit of Packs..." opens its page, with the packs in the side bar
- "Connect an AI Assistant..." opens its page in the same tab, or beside Welcome when that is kept
- a folder opened before has its name, where it is, and on hover what the last scan found
- a click on one opens it, with the settings file it had
- two clicks quickly after each other open it once
- one that is not there any more cannot be opened, only removed
- the x removes one folder, and it is gone from File > Open Recent too
- the x of the last one leaves the words for no recent folders
- a right click on a folder shows what can be done with it
- that menu opens it, with another settings file or without its own
- no settings file chosen: nothing is opened
- that menu copies the path, and removes the folder from the list
- five folders are listed, and "More..." has all of them in the box at the top
- the last three scans have a picture, the size and what is wrong; a click opens one
- a right click on a scan has the same menu
- the folders are there before their counts are read
- without the counts the folders are still listed, and nothing is said about it
- a list that cannot be read is said at the bottom right
- "Read the Guide" opens it in the browser
- "Add a Language or Framework" shows the packs in the side bar
- "Show welcome page on startup" is saved: without it the next start has an empty window
- the keyboard goes from row to row, and Enter opens one
- a very long folder name does not push anything out of the page
- in a narrow and low window everything can be scrolled to

### Closing tabs

- the x of the last tab goes to Welcome, and the x of Welcome leaves an empty window
- the empty window has the ways on, with their keys, and each works
- without folders opened before, the empty window has no "Open Recent"

### Opening a folder

- says how far it is: each step, the seconds, the folder, and what helps
- the name of the folder is in the search field and in the side bar, and a line moves under the top
- Stop leaves it, and Welcome is back
- Stop that is refused says why, and it goes on
- "Show Output" opens the panel with what lay says, always at its last line
- "Show Output" once more leaves the output there
- what somebody scrolled up to in the output stays in sight while more comes
- other pages can be opened meanwhile, and the status bar leads back to how far it is
- the last of those pages closed goes to Welcome, as everywhere, and the folder goes on being opened
- File > Close Folder and "Scan Again" work while it is opened
- when the app closes the folder Welcome comes back
- in a narrow and in a low window it can all be read and used

### A folder that could not be opened

- says which one and why, with the ways on
- Try Again, Open Folder... and Close Folder ask the app
- "Open with a Settings File..." asks for the file and tries again with it
- a long reason is shown whole and scrolls, with what lay said in the output
- no folder was named: it still says what went wrong
- one that goes wrong on its way: the reason takes the place of the steps
- Close Folder after it goes back to Welcome
- another folder is opened from Welcome after it: how far that one is comes in sight
- the status bar leads back to the reason from another page
- a folder that is refused at once is said on the page

## The System map of a project with many apps

`system-2.mjs`, 53 lines


### The overview

- a project with more than 60 parts opens with its overview: the apps, the largest first, and what is around them
- "+ 4 more apps" shows them, and "show fewer" hides them again
- the same for services and for outside services
- one click picks an app and shows its details, and stays in the overview
- a double click goes into the app, and Escape back to the overview
- what the details say about clicking is what clicking does
- one record type is not "1 record types"
- the wheel moves it up and down, Ctrl and the wheel make it larger
- everything of a high overview can be reached with the wheel
- the wheel stops at the ends: the map is never moved out of sight
- the names are large enough to read, also in a small window
- "Show Every Part" shows them all, and "Show Overview" goes back
- every part of 150 fits in the window, and each one is there or folded in its box
- the settings say which of the two opens first
- "Shown on the Map" says that its choices are for the whole map, with the way there
- Find marks what is on the overview, and Enter picks it
- Find also finds an app that is behind "+ 4 more apps", or says where to look
- Find with nothing found says so and stays where it is
- a click in the tree goes to the app, and its row stays marked
- the key has the signs that the lines have
- nothing is cut off and every button has a name
- a very long name has its end cut with dots and is whole in the tip

### Right click in the overview

- on an app
- on "+ 4 more apps", which is no part: the menu of the map
- beside the boxes: "Show Every Part", and "Expand All" is off
- on a line between two apps: "Open Both Side by Side"

### One app

- it shows what starts it, the apps, the records and the outside services
- a click on "Timers" and on "Record changes" lists the functions, and one of them opens
- one function is not "1 functions"
- "+ 6 more connected apps", records and outside services open and close
- a double click on a connected app does what the words over them say: "double-click to compare"
- a double click on a connected app shows the two side by side
- a double click on a record opens its fields
- a double click on an outside service shows who calls it
- details: the apps it connects to, all of them after "show all", and one opens both side by side
- details: the number beside a record opens the places in the code
- details: "compare with" has every other app and service and opens both
- details: timers, saved records, routes and functions open, and each leads to its part
- details: the problems of the app, and every link with its code
- details: a small label stays on one line

### Two apps side by side

- the calls, the records and the numbers, on the map and in the details
- a name in the details goes to that app
- two with nothing between them say so
- an app beside itself, or one that is gone, does not end in an empty page

### One part, and the way back

- a function: what starts it and what it does
- a record: which apps read and write it, with "+ more" for a long list
- a double click on the function in the middle opens its page
- each step of the path goes there
- Escape goes back one step at a time, and stops at the overview
- Back and Forward of the window go to the same places
- after a reload it stands at the same place
- a long way still has its first step and its last five
- "Fit to Window" and f at a place that is higher than the window show all of it

## The pages about the parts

`system-3.mjs`, 70 lines


### Functions and routes

- all of them, with their app and what starts them, and the field is ready to type in
- the search finds by a function
- the search finds by a route
- the search finds by an app
- the search finds by a record
- the search finds by a field
- nothing found says so with the words that were typed, Escape brings all back
- Enter opens the first one
- a click opens one in a tab of its own, and the list keeps its tab
- the arrow keys go through the list from the field, as in every list of VS Code
- what was typed is still there after another tab was looked at
- a project without functions says so
- more than fifty: it shows fifty, says so, and finds the others
- a very long name does not push the others away, also at 620 px

### The page of a function

- its name, app and place in the code, which opens in the editor
- the drawing: what starts it, what it reads, changes and sends, and who feels it
- a drawing that is wider than the page can be moved sideways to its end
- a click on a record shows its fields, comments and code lines
- "close" and Escape close it, and a second Escape goes back to the list
- "fields of parcel" opens the fields of the record
- a click on an outside service shows the code line of the call
- a click on the function itself shows where it is declared
- a double click on a route or another function opens its page
- a click on a record that the next function changes says who changes it
- a click on a box that says "nothing" does nothing
- what it reads: the fields and who sets them
- "Show as a list" has the same facts in words, and its names open
- a route: a web request starts it, and what it calls
- "back" goes to where it was opened from, "all functions" to the list
- no "back" when there is nothing to go back to
- the key under the drawing has the signs that the lines have
- a function that is gone says so, with a way on, and the last tab closed goes to Welcome
- the path and the tree name the same function
- Ctrl+F does not leave a find box that finds nothing here

### Fields

- who writes, reads and selects each field, and the names open
- a record without named fields says so in a sentence
- a record that is gone says so
- "back" goes back to where it came from
- at 620 px the table can be read or moved sideways

### Timers

- when, which function, its app, what it reads and writes
- its app, and what it reads and writes, are links too
- a project without timers says so
- a pattern that is no time is shown as it was written
- at 620 px the table can be read or moved sideways

### Your map

- what was found and what was not, each with its line, which opens in the editor
- a row that was found shows its line on the map
- the parts without connections open and fold, and one of them shows on the map
- "copy" copies the report as text and says "copied", and later "copy" again
- the rows can be used with the keyboard
- it counts in plain words: "1 part", not "1 isolated node(s)" or "2 assertion(s)"
- a project without a lay.ts says what one is for, not "user map : 0 connection(s)"

### Packs

- every pack: those in use first, with what was found
- one thing is not "1 parts", "1 links" or "1 problems"
- a click in the side bar opens the page of that pack, a double click keeps its tab
- the groups fold, also while something is typed in the search
- a pack that is gone says so
- a pack that failed is first, with its error whole and readable
- a pack of the project shows its file, which opens in the editor
- no pack at all says so
- it says how to get more in a way that a person can follow: a link or a command

### Every page

- function: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- function, one: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- fields, one: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- timers: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- checks: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- packs: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- packs, twenty: nothing cut off, nothing without a name, in 1400, 620 and 420 px high
- while the parts are read each page says so, and then shows itself
- when they cannot be read each page says why, with "Try again", which works
- every page has its heading at the same place and in the same size

## Details of a part and of a link

`system-4.mjs`, 32 lines


### Details of a part

- says what it is, where it stands in the code, and what it holds or is held by
- a name above it goes to the part that holds it
- "Go to Code" shows it on the code map
- "Open Its Page" opens the page of a function
- "Open Its Fields" opens the fields of a record
- the sign beside its file opens the editor at the line
- the sign beside a place in the code opens the editor there, and does not unfold the row
- a click on a place in the code shows the lines around it, with that line marked, and again hides them
- lines of code that cannot be read say so in plain words
- while the lines are read it says so
- Outgoing and Incoming name every link with its kind and count, and fold
- a part in a link is a way to that part
- the row of a link picks that link, and Back returns to the part
- a part that holds others lists the links of what is in it, and what is in it
- its problems are listed with their place in the code
- a part that is in no file says so
- no raw data of the program (braces and quotes) stands in the facts about a part
- without a choice it counts the parts and the links of every kind, and both lists fold
- a part without connections has a small mark, with words for it when you point at it
- the rows that can be clicked can be reached and used with the keyboard

### Details of a link

- both ends are ways to that part
- a link seen in the code and one that is worked out say so
- a link of your map that was found says so, and has a tick on the map
- the same words for the same thing: "Seen in the code" on the map, and in its details
- its places in the code fold, open and lead to the editor
- no raw data of the program (braces and quotes) stands in the facts about a link
- Escape leaves the link

### The panel and the path beside the map

- a panel that was closed by hand stays closed at the next pick, and Ctrl+J brings it
- the path has the boxes around the part, and a step picks that box
- the first step of the path, the project, leaves the part: the whole map is shown with nothing picked
- a low window (420 px) leaves room for the map or the page beside the panel
- in the narrow window (620 px) and the low one (420 px) the details can be read to their end

## Find, right click and filters of the System map

`system-5.mjs`, 43 lines


### Find on the map

- Ctrl+F and the icon beside the tabs open it with the pointer in the field
- what is found is marked on the map, the rest is dim, and it is counted
- only boxes that have the words on them are found
- Enter goes to the next, Shift+Enter to the one before, and round at the ends
- the arrows in it do the same, and are off while nothing is found
- Escape and the x close it and take the marks away
- a part in a folded box is found, and the box opens for it
- capitals make no difference, and spaces around the words neither
- only what the filters show is counted, and the count is never more than there is
- F3 and Shift+F3 go to the next and the one before, as in VS Code
- opened again it still has the last words, as in VS Code
- it stands clear of the map and of the zoom buttons, also in a narrow window

### Right click on the map

- on a function: what can be done with it, and it is picked
- on a part that holds others: Collapse, and then Expand
- on an outside service: only what is possible for it
- Copy Name and Copy Relative Path copy just that
- Show on the Code Map goes there
- Open in Editor opens the file at the line
- on a line: its details
- beside the parts: the whole map
- Escape and a click elsewhere close the menu and change nothing else
- a second right click moves the menu to the other part

### Shown on the Map

- it is folded at first, and has the groups of parts and links with their numbers
- without "Runs" those parts go from the map, and come back
- without "Stores" those parts go from the map, and come back
- without "Outside services" those parts go from the map, and come back
- without "Apps and config files" those parts go from the map, and come back
- without "Starts" those lines go from the map, and come back
- without "Calls" those lines go from the map, and come back
- without "Reads and writes" those lines go from the map, and come back
- without "Connects" those lines go from the map, and come back
- without "Contains" those lines go from the map, and come back
- one kind of a group: the group then has a stripe, and a click on it changes all of them at once
- a click on the words ticks the box, for a group as for every other row
- without what one pack found
- only parts with problems, and only links seen in the code
- everything off says so, with a way back
- "Clear All Filters" under the list, and in the menu beside the tabs
- the menu beside the tabs and the list are the same switch
- the setting "hide worked out links" is where it starts, and is no filter of its own
- a part that is filtered out comes back when it is asked for in the tree
- what is picked and then filtered out is let go, and its details too
- the space bar ticks with the keyboard, and Tab goes from row to row

## The tree of parts, and the rare states of the map

`system-6.mjs`, 28 lines


### The tree of parts

- a click shows the part on the map and picks it, and its row stays marked
- a click on the map marks the row in the tree
- a double click opens the page of a function and of a record
- a click on a group folds it, and again opens it
- a right click: what can be done with the part
- Show Details of a right click shows the details of that part
- Open, Copy Name and Copy Relative Path of a right click
- the filter keeps the parts with that text, and Enter shows the first
- Enter with nothing found does nothing

### Something is missing, slow or very long

- a project without parts says so, why, and what can be done
- a way it names there can be clicked: no file name of a page that the project does not have
- packs that ran and found nothing are told apart from packs that do not fit
- the keys of the map do nothing on a map without parts, and break nothing
- parts without any link: the map has no key, and the parts are there
- one single part stands in the window, not blown up
- they cannot be read: it says why, and "Try again" reads them
- reading them again fails: the map stays, with a line that says so, and goes after the next good one
- while they are read again the map stays and can be used
- a picked part that is gone after a new reading leaves no dim map and no old details
- an address with a part that is not there opens the map as it is
- the details still come when the server has no answer about one part
- a piece of code that cannot be read says so in its place
- a connection of lay.ts that was not found has a cross, and the key and the details say it in the same words
- very long names end in dots on the map and do not leave their boxes
- names in other letters, and with signs of HTML, are shown as they are
- a part of a kind that lay does not know has the sign and the name that its pack gave
- two parts that call each other, and one that calls itself, are drawn
- a map of 600 parts is drawn within 20 seconds, says meanwhile that it is busy, and can be left

## The System map with every part

`system.mjs`, 41 lines


### Picking on the map

- a click on a part picks it, lights what it connects to, and shows its details
- a click beside the parts takes the choice back, and the panel stays
- Escape takes the choice back
- one after another: only the last is picked, and the details follow
- a part that holds others is picked by its title
- a click on a line picks the link, lights its two ends, and shows where it is in the code
- the picked part is remembered in the address, and is picked again after a reload
- opened at a picked part, the map stands in the window and is not cut off at one side
- Back and Forward go through what was picked
- an address with a part that is not there shows the map without a choice
- with "Open on pick" off a click picks and leaves the panel closed

### Opening from the map

- a double click on a function opens its page
- a double click on a route opens its page
- a double click on a record opens its fields
- a double click on a part that holds others folds it, and again opens it
- a double click on a service shows its details at least
- a double click on a store shows its details at least
- a double click on an outside service shows its details at least
- a double click on a file with settings shows its details at least
- a double click on a timer shows its details at least
- a double click on a line shows its details at least

### Moving about on the map

- at first the whole map is in the window
- the wheel makes it larger and smaller, around the pointer
- it stops at the smallest and the largest size
- the buttons: Zoom In, Zoom Out, and Fit to Window
- dragging moves it, and the end of a drag picks nothing
- a hand that shakes a little (3 dots) still picks
- f and "Fit to Window" beside the tabs bring everything back after moving away
- the map stays fitted when the window changes its size
- opening the panel does not push what is picked out of sight
- pointing at a line says in words what it is, and away from it the words go
- the words at a worked out line are the words of the key: "Worked out"
- the key names only the lines that are on the map now
- every sign in the key looks different
- the key goes with the setting for it

### Folding on the map

- the arrow of a box folds it into one part with the number of what is in it, and opens it again
- the links of what is in a folded box go to the box, and a line shows all of them
- Collapse All and Expand All, with the keys and the icons beside the tabs
- "Fold as at the Start" folds back to how the map opened
- a part that is picked in the tree is shown, also when its box was folded
- folding and unfolding while the map is still being drawn ends right

## The command line: live traffic as it happens

`terminal-10.mjs`, 14 lines


### lay live

- starts the page and a second listener, says where, and takes traffic on it
- --token is asked of whoever sends
- a token name in the settings of the project itself is not used, and lay says so
- --listen on the network without a token is refused before anything starts
- --listen with a word that is no address is called wrong, not in need of a token
- a --source that does not exist is named with the ones that do
- live pull with two folders is refused
- live pull --source twenty without an address or key says which variables to set
- a source that is a file of the project runs only with --local-packs

### lay live env and lay live run

- env prints the lines for bash, PowerShell and cmd
- run starts the command with the preload, and what it calls is recorded without the query
- LAY_SERVICE gives the program another name, and LAY_DISABLE records nothing
- run ends with the exit code of the command, and names one that is not there
- --listen of live env and live run is in the help

## The command line: the security check

`terminal-11.mjs`, 14 lines


### Security check

- without a lockfile it says that nothing was checked, and ends with 2
- without a terminal it sends nothing, says how to agree, and ends with 2
- --online on says what goes to whom, sends names and versions only, and shows the finding with its fix
- --fail-on ends with 1 at that level or above, and with 0 below it
- --online off takes the yes back and shows the last answer without asking
- after --online off without an answer it does not send you to a command that does not ask
- --format json and md print the same finding, for a program and for a page
- --json is short for --format json, as in the other commands
- a service that does not answer is named, and a check that must be complete then ends with 2
- neverSend keeps a name on this computer, and --accept-unchecked accepts it
- a package of a registry of your own is not sent, and is listed as not checked
- a mistake in the security settings sends nothing and ends with 2
- --out and --config are used, and --exclude leaves a lockfile out
- wrong values are named with the right ones

## The command line: check and diff

`terminal-2.mjs`, 17 lines


### lay check

- prints one line for each problem as file:line:col, and a last line that says ok
- a broken import ends with 1
- --fail-on none, warn and info decide the exit code
- --json and --format json print the same report
- --format md prints headings and lists
- wrong values are named with the right ones, and end with 2
- --since tells only what is new, and ends with 1 for a new error
- --since with nothing new ends with 0, with an unknown ref or without Git with 2
- the rules file forbids a link, by default as an error
- a mistake in the rules file is told
- a mistake in the rules file names the file once
- a rules file lay cannot read at all does not end as "ok"

### lay diff

- tells what is new, what broke and where
- --format md and --json print the same changes
- no ref, an unknown ref, a wrong format and a folder without Git are named
- GIT_DIR of the terminal is not used, and a temporary folder inside the project is refused
- without Git the answer is a sentence with the folder in it, not the raw text of git

## The command line: query, projects and the output folder

`terminal-3.mjs`, 25 lines


### lay query

- search finds by name and path, the best first, and --kinds and --limit narrow it
- show has where it is, what is in it and its links with the code
- deps and callers are the two directions of the same link
- flow draws the calls as a tree, --in turns it round, --depth stops it
- path shows the way from one to the other, or says there is none
- summary, cycles and broken
- table sorts, filters and pages, and says which rows it shows
- --json works in every query, and prints nothing else
- says how old the scan is, and what to do without one
- wrong names, kinds and numbers are named
- an option that does nothing for this query is refused

### lay projects

- --json tells what the last scan of each folder said, also of one without a scan and one that is gone
- without --json it prints text to read
- without a folder it says that one is needed
- an unknown option is refused, not read as a folder

### Small texts of lay query

- broken --severity error counts what it shows, not also what it leaves out
- the command that refreshes a scan names the folder that was asked about

### Where the output goes

- --out makes a new folder with a mark, and takes it again the next time
- --out takes an empty folder
- --out in the project, in a Git repository, on a file or in a folder with other things ends with 2
- LAY_HOME that is relative, starts with ~ or is in the project ends with 2
- a link to a folder is followed first: one that ends in the project is refused
- a saved file with a second name elsewhere is not written over
- without a scan in --out, the command to run names that --out too
- --out with a name Windows reads as another one ends with 2

## The command line: system, packs, test and the settings file

`terminal-4.mjs`, 21 lines


### lay system, packs and test

- lay system prints the parts by kind, the links by kind and the issues
- lay system --json prints the whole model
- lay system --only takes one pack or more
- lay system --only with a pack that does not exist says so
- lay packs says for each pack if it applies and why
- lay packs --json has the same packs
- code packs of the project run only with --local-packs, JSON packs without it
- lay test ticks what is there, names what is not with its line, and ends with 1
- lay test --json has every connection
- lay test ends with 0 when all is there
- lay test without a map ends with 1 and says how to write one, and without the map pack with 2
- lay test refuses --only, and says why

### The settings file

- --config takes another file, and a missing one is named
- include and exclude decide what is read
- broken JSON, a list and an empty file are told, and lay goes on
- a value of the wrong kind is told by its name
- a setting with a wrong name is told, not passed over
- a pack to disable that does not exist is told
- an include that matches nothing is told
- more files than maxFiles is refused with what to do
- ignorePackages takes a package out of the problems, and says how many

## The command line: kits

`terminal-5.mjs`, 17 lines


### Kits

- without a kit, list says how to import one and names the packs that are built in
- library lists the packs lay ships, and add installs one that is switched off
- --dry-run shows what a kit has and installs nothing
- import takes one pack file with rules, and it works at once
- code runs only after trust with the hash that show prints, and stops when the code changes
- untrust switches code off again
- untrust with a pack the kit does not have says so, as trust does
- trust without a hash, with half a hash or without a pack says what is needed
- an installed kit works in a scan, one that is not allowed is named, and --no-installed-packs leaves all out
- export writes a kit that another lay imports
- export --from takes the packs of a project, --settings its settings too
- export does not write over a file that is not a kit, or into a folder that is not there
- remove takes a kit away, also one that is broken, and names one that is not there
- a file that is no kit is refused with the reason
- a missing name shows how the command is written
- --json prints {"ok": true} or {"ok": false} with a code, for list, library, add, show, trust, untrust, remove and export --out
- --json prints {"ok": true} for every kit command, also export without --out

## lay serve and its addresses

`terminal-6.mjs`, 36 lines


### Starting lay serve

- says what it serves and where, and how to stop it
- serves a saved scan at once and says how old it is; --rescan reads again
- a saved scan with another exclude is not used, and lay says why
- a busy port: the next free one is taken and printed
- a busy port that was asked for with --port is named, so you know why it is another one
- --host with an address of the network is warned about before anything is served
- wrong ports and too many folders are named
- --diff loads the changes since a Git ref for the page
- lay watch sees a new file, tells the page and has it in the map
- in VS Code an open request reaches the editor, only from the page of lay itself
- stops when the program that started it is gone

### What the page asks

- /api/meta has the name, the counts and the version
- /api/tree, /api/entity, /api/relation and /api/summary give one thing, and 404 for one that is not there
- /api/search finds, stays empty without a word, and names a wrong kind
- /api/table pages, filters and names a wrong kind, column and direction
- /api/issues counts, filters and names wrong values
- a number below zero is refused by every address that takes one
- /api/flow, /api/path, /api/edge and /api/cycles answer, and name what is missing
- /api/aggregate takes a question as JSON and refuses anything else
- /api/system and /api/system/node give the parts and one part
- /api/touches tells what a file uses, and 404 for one that is not in the scan
- /api/diff without --diff says how to get one
- /api/source shows lines of a file, and nothing outside the project or secret
- /api/events stays open and says connected

### What nobody should ask

- an address that is not there is a 404 in JSON
- a wrong method is a 405 that names the right one
- another host name is refused, on the page and behind it
- no address gives a file from outside the page, however it is written
- the page itself, its files and an address inside the page answer
- a script or picture that is not there is a 404, not the page
- a body that is too big is refused and the server lives on

### Live traffic on the same port

- /api/live/overlay, recent, test, sources and stream answer without any traffic
- a wrong window or limit is refused with the ones that work
- an event that is sent is in the recent list and on the map
- OpenTelemetry traces, metrics and logs are taken
- a wrong type, method, body or a page of another site is refused

## The command line: traffic from files, and the live test

`terminal-7.mjs`, 22 lines


### lay ingest

- event lines are imported once, however often the file is given
- a file that has grown gives only its new lines
- importing a file again says that it is known, not only zero lines
- access logs of nginx, Traefik and Caddy are read
- OpenTelemetry JSON is read
- a wrong --format does not spoil the file for the right one
- a file of which nothing could be read does not end as if all is well
- "1 line", not "1 lines"
- keeps no address, user, query or token
- --project names the project, and the traffic is on its map
- an app that reports with the name in its package.json is known as the service that is built from its folder
- --follow keeps reading
- a missing file, format or service is named, and ends with 2
- a folder instead of a file is called a folder
- after a mistake the reason is the last thing on the screen, not above the whole help of live traffic

### lay test --live

- passes when the link was seen, and says so
- without traffic it says that it cannot know; --require-observable makes that a failure
- --since takes a time with a zone
- a map with a mistake, or with nothing marked live, ends with 1
- wrong windows and options are named, and end with 2
- --strict and --window without --live say that they belong to --live
- the help says which period is used without --window

## lay mcp

`terminal-8.mjs`, 24 lines


### Talking to it

- says hello in each version of the protocol it knows, with its name, its version and how to begin
- a client with a version it does not know gets the newest one it does
- several messages in one line get their answers in one line
- answers without hello to a client that names the version in each message
- lists the nine tools of the document, each with a description and a schema that refuses other names
- a wrong message gets an error and the server goes on
- stops with 0 when the client is gone
- a word or an option it does not know is named
- a --root that is not there is told, not called a project without a scan

### The tools

- projects lists the scan with its id and age
- overview has the apps, services, datastores and the failed line of lay.ts
- search finds code and parts, and in, kind, limit and similar narrow it
- connections shows what goes in and out of a part, and the way between two
- touches shows both sides of a file, a symbol and a part
- issues shows errors and warnings first, the rest when asked
- security and live say what to do when there is nothing yet
- live has the traffic that was recorded, in each of its views
- security gives the answer of the last check, and asks nobody
- scan reads the code again, and the next answer knows it
- every tool names what is wrong with its arguments and what is right
- a kind that does not exist gets the kinds that do
- live refuses a wrong window, also when there is no traffic yet
- --config that is not there is told by scan
- CLAUDE_PROJECT_DIR is the project when there is no --root, and without both the folder it is in

## The command line: your own map and packs

`terminal-9.mjs`, 35 lines


### lay.ts

- a direct link passes, by name, by id and by a key of the map
- "reaches" passes on a route, a plain link does not
- the direction and the kind matter
- something planned fails until it is there, and an optional link is skipped
- an unknown name is called unknown
- a name is found in any case, and by a part of it
- a line that passes says which code it is, and that a name was only found by a part of it
- a link from a thing to itself is a mistake
- a flow passes when each step is linked to the next, and else names the first step that is not
- a comment "@lay writes x" is a line of the test too
- two maps, one in JavaScript, are both tested
- strict warns about a link nobody declared
- an empty map and a value that is no literal are mistakes
- a map in a folder where every file becomes a page is a mistake
- a name that fits two parts is reported with both
- a file lay.ts that is no map is left alone

### Your own packs

- the example of a JSON pack in docs/PACKS.md works as it is written there
- the two code packs in docs/PACKS.md work as they are written there
- a JSON pack with a mistake is named with the field that is wrong
- the example pack for node-cron finds a job
- a pack that throws is named, and the others go on

### The packs of the library

- php finds the routes, tables and services of a Laravel project
- expo finds the settings and the build profiles of an Expo app
- supabase finds the tables and edge functions of a project
- react-router finds the pages of an app
- shopify finds the webhooks of an app
- hono finds the routes of a server
- prisma finds the models of a schema
- mastra finds the tools and agents of a project

### The settings of the documents

- lay lets other programs go first, unless LAY_PRIORITY is normal
- LAY_DEBUG shows where in the code a mistake was found
- comments and trailing commas are allowed in lay.config.json
- packs takes a folder, declarativePacks a pack in the file itself, and packInclude lets packs read more
- a declarativePacks entry that is no pack, such as the name of a file, is told
- disable leaves a pack out and says so

## The command line: help and scan

`terminal.mjs`, 39 lines


### Help

- lay, lay help, lay --help and lay -h print the same help
- --version, -v and version print the number and nothing else
- lay scan --help shows how to use it
- lay check --help shows how to use it
- lay serve --help shows how to use it
- lay watch --help shows how to use it
- lay diff --help shows how to use it
- lay system --help shows how to use it
- lay packs --help shows how to use it
- lay test --help shows how to use it
- lay kit --help shows how to use it
- lay security --help shows how to use it
- lay query --help shows how to use it
- lay mcp --help shows how to use it
- lay projects --help shows how to use it
- lay live --help shows how to use it
- lay ingest --help shows how to use it
- every option of check is in the help, also --fail-on info and --json
- an unknown command is named, with where the help is
- an unknown option is named
- an unknown option gets an answer of lay, not the advice of Node about "positional arguments"
- a folder that does not exist is named by every command
- the same mistake ends with the same exit code in every command
- two folders where one is wanted are refused

### lay scan

- says what was read and where the map is
- the map goes to LAY_HOME/projects/<name>-<12 letters>
- changes nothing in the project
- one of something is "1 issue", not "1 issues"
- --json prints one object and nothing else, with the steps on the other channel
- without a folder it reads the folder you are in
- --exclude leaves out a folder, a path and a pattern, and may be repeated
- --typecheck on finds a type mistake, off does not look, and anything else is refused
- without a tsconfig, "typecheck on" is not said when no file was checked
- --tsconfig reads the files of that tsconfig
- --tsconfig with a file that does not exist is refused, not left out in silence
- an empty folder is no mistake
- a folder name with spaces, brackets and accents works
- a file instead of a folder is refused
- LAY_MAX_MEMORY_MB with a value lay cannot use is told

## Closing tabs, the Welcome page, and scrolling the details

`welcome.mjs`, 7 lines


### Closing tabs

- the x of the last tab goes to Welcome, and the project stays open
- Close All goes to Welcome too
- the x of Welcome leaves an empty window with shortcuts, that lead back

### Welcome

- every row does what it says
- in a browser has no rows that need the app

### The browser tab

- has the icon of lay

### Details

- of the code scroll with the wheel to their last line

## The window: sizes, colours, every page, a narrow window

`window-2.mjs`, 61 lines


### Sizes

- 1900 x 1000: the rows and columns fit in the window, and every button of them can be clicked
- 1400 x 900: the rows and columns fit in the window, and every button of them can be clicked
- 1100 x 700: the rows and columns fit in the window, and every button of them can be clicked
- 1099 x 700: the rows and columns fit in the window, and every button of them can be clicked
- 900 x 600: the rows and columns fit in the window, and every button of them can be clicked
- 720 x 500: the rows and columns fit in the window, and every button of them can be clicked
- 719 x 500: the rows and columns fit in the window, and every button of them can be clicked
- 620 x 420: the rows and columns fit in the window, and every button of them can be clicked
- 500 x 420: the rows and columns fit in the window, and every button of them can be clicked
- 400 x 420: the rows and columns fit in the window, and every button of them can be clicked
- 400 x 270: the rows and columns fit in the window, and every button of them can be clicked
- a window that is made smaller and larger again divides itself anew each time
- a high panel makes room when the window is made lower
- 400 x 270 with the panel open: something is left of the page, and the panel can be closed
- 900 x 420 with the panel and the details under the page open: something is left of each
- the parts of the side bar do not lie over each other in a window 600 high, with "Shown on the Map" open
- the parts of the side bar do not lie over each other in a window 420 high, with "Shown on the Map" open
- the parts of the side bar do not lie over each other in a window 420 high
- the parts of the side bar do not lie over each other in a window 270 high
- 400 x 270: there is a sign that more places are out of sight in the icon bar
- 400 x 270: the wheel over the icon bar brings its last icons in sight
- the menu File can be read to its last row in a window 270 high, and the window does not move for it
- the menu View can be read to its last row in a window 270 high, and the window does not move for it
- the menu Go can be read to its last row in a window 270 high, and the window does not move for it
- the menu Help can be read to its last row in a window 270 high, and the window does not move for it
- after a menu that is too high is closed the window is back in its place
- the menus of the gear and of a tab stay in a window of 400 x 270
- the search opens inside a window of 400 x 270
- 720 to 1099 wide: the edge of the side bar can be dragged, or is not there
- 720 to 1099 wide: the icon of the second side bar does something, or is not there
- the key of the System map keeps clear of the zoom buttons in every width
- the status bar leaves out what does not fit, and never cuts a word

### Colours

- dark: every text of the bars and the pages stands out from what is behind it
- light: every text of the bars and the pages stands out from what is behind it
- the theme follows the computer while the page is open

### Every page

- System map can be read and used in 1100, 620 and 400 px, and 270 px high
- Code map can be read and used in 1100, 620 and 400 px, and 270 px high
- Problems can be read and used in 1100, 620 and 400 px, and 270 px high
- All code can be read and used in 1100, 620 and 400 px, and 270 px high
- Calls can be read and used in 1100, 620 and 400 px, and 270 px high
- About this project can be read and used in 1100, 620 and 400 px, and 270 px high
- Import cycles can be read and used in 1100, 620 and 400 px, and 270 px high
- Functions and routes can be read and used in 1100, 620 and 400 px, and 270 px high
- Timers can be read and used in 1100, 620 and 400 px, and 270 px high
- Your map can be read and used in 1100, 620 and 400 px, and 270 px high
- Security can be read and used in 1100, 620 and 400 px, and 270 px high
- Changes can be read and used in 1100, 620 and 400 px, and 270 px high
- Packs can be read and used in 1100, 620 and 400 px, and 270 px high
- Connect AI can be read and used in 1100, 620 and 400 px, and 270 px high
- Settings can be read and used in 1100, 620 and 400 px, and 270 px high
- Welcome can be read and used in 1100, 620 and 400 px, and 270 px high
- at 1100 px All code still shows where a function is: the column File is no "a..."

### Narrow window

- the side bar starts hidden, and Ctrl+B and its icon lay it over the page
- a click beside it closes the side bar over the page
- Escape closes the side bar over the page
- a page of its list closes the side bar over the page
- with the side bar over the page one click on another icon shows its place
- a part that is picked in the list over the page is picked on the map
- the side bar stays inside a window of 400 x 270 and leaves a strip to click beside it
- the details are under the page, folded, and open and fold with a click
- there is no icon for a second side bar, and Ctrl+Alt+B breaks nothing

## The window: the server, messages, inside VS Code, the keyboard

`window-3.mjs`, 48 lines


### Messages of the scan

- open from the status bar, with every message in full, and take the focus
- Escape closes them
- a second click closes them
- a click beside them closes them
- Escape gives the focus back to the count
- 340 long ones scroll inside a window of 400 x 270, and it says how many are not shown
- no messages: no count of them

### Status bar

- the count of problems opens and closes the panel with them
- the names of the packs open the page about them
- every item has a tip that says more than its text
- Reload asks the server again

### While lay reads

- "Loading…" stands where the page comes, the rest of the window is there, and an icon can be clicked already
- the parts are still being read: it says so, and the code map can be opened meanwhile
- an answer that says the server is out of order is shown, and "Try again" goes on
- a scan of last time that is read again, or could not be, is said in the status bar and above the map
- a very long project name ends in "…" in the search field and the path, and the name of the page stays whole

### The server stops

- "Offline" is in the status bar, the page stays, and both are over when it is back
- Reload meanwhile says that it failed, in whole sentences
- a page that is opened meanwhile says why it is empty, once, and fills itself when the server is back
- what went wrong is said in words a person knows, not as "Failed to fetch"
- the search still finds the parts, and says that the code could not be searched

### Another project

- is served at the same address: its name is shown and the tabs of the first one are gone
- the name of the browser tab says which project it is, so that two of them can be told apart
- sizes of the window are the same for every project

### Inside VS Code

- one row at the top, and no icon bar, status bar or window buttons of its own
- it has the dark colours of the editor, whatever the computer has, and offers no theme of its own
- it has the light colours of the editor, whatever the computer has, and offers no theme of its own
- its menu opens every place
- its menu has View, Go and Help inside it, and Settings
- the keys 1, 2, 3 and / work, and those with Ctrl and the F keys are left to the editor
- no tip or menu names a key that does not work there
- the icons show and hide the side bar, the panel and the details
- what matters most of the state is said in the row: here that the types were not checked
- closing the last tab goes to Welcome there too
- a tab opened on a page about one thing shows that page
- 1400 x 800: the row and the bars fit in the tab of the editor
- 900 x 500: the row and the bars fit in the tab of the editor
- 620 x 420: the row and the bars fit in the tab of the editor
- 400 x 420: the row and the bars fit in the tab of the editor
- 300 x 300: the row and the bars fit in the tab of the editor

### With the keyboard only

- Tab goes through the bars in the order they stand, on the System map
- Tab goes through the bars in the order they stand, on the Code map
- whatever has the focus shows it
- a field that has the focus has another edge than one that has not
- the parts: arrows move, Right and Left open and fold, Home and End, Enter picks one
- the first Tab goes to the menus, the arrows from one to the next, and Escape closes an open one
- every button, field and tab has a name, and the bars are named landmarks
- a tab says that it is the shown one, and what it shows is its panel

## The window: panel, second side bar, title row, path

`window-4.mjs`, 40 lines


### Tabs

- a tab can be dragged to another place, and the page that is shown stays the same
- while a tab is dragged a line shows where it will come, and Escape leaves all as it was
- the right-click menu of a tab names the keys
- a visit to Changes with nothing to compare is no fault in the console

### Edges and the icons at the left

- a side bar that is dragged all the way in is closed, and opens again with the size it had
- the panel too
- an edge says how small and how large it can be
- no icon is marked while the side bar is hidden

### Panel

- Ctrl+J, the icon at the top and its x open and close it
- every tab of it shows its list, with a click and with the arrow keys
- on the pages about code it has no Details: those have their own column
- Ctrl+Shift+M shows the problems, and closes the panel when it shows them
- the filter and the three signs narrow the problems, and "Clear Filters" brings them back
- Escape empties the filter of the problems, as in VS Code
- Maximize takes the place of the page, and Restore gives it back
- after Maximize, closing it and opening it again gives back the page
- with the panel maximized a click on an icon shows its page
- with the panel maximized a page from the search is shown
- Reset Sizes gives a maximized panel its first size, and it is not maximized when it is opened again
- its edge drags, stops at the smallest and largest size, and a double click resets it
- its edge moves with the arrow keys
- a reload remembers that it is open, and how high
- a reload remembers which of its tabs was shown, as VS Code does
- its list scrolls to the last problem
- Live Calls can be turned on when live traffic is off

### Second side bar

- stands beside the pages about code, and its x, Ctrl+Alt+B and the icon hide and show it
- is not there on the System map, nor its icon
- its edge drags, stops, resets with a double click, and is remembered

### Reset Sizes

- in View > Appearance gives every bar its first size, shows the side bar, and leaves the panel open or closed

### Title row

- the search field names the project and opens the search
- in a browser there are no window buttons
- the window buttons ask the window for what they say
- a maximized window has Restore, and the button follows the window
- a window with a title bar of its own gets no buttons in the page
- the free room of the row moves the window, and none of its buttons does

### Path

- names the project and the page, and the project leads to the map of its place
- leads through the folders to what is picked in the code
- names the app and the part on a page about a part, and leads to it on the map
- says that what was picked is no longer in the scan
- a step that does not fit ends in "..." and has its name as tip

## The window: tabs, back and forward, icon bar, side bar

`window.mjs`, 59 lines


### Tabs

- a page from the side bar opens in italics, and the next one takes its place
- a double click on a row, on the tab, "Keep Open" and Ctrl+K Enter each keep it
- a new tab comes to the right of the one that is shown
- a click shows the page of a tab, and opens no second one
- the x closes the shown tab, and the one used last is shown
- the x of another tab leaves the shown one alone
- a middle click closes a tab, without showing it first
- Ctrl+W and Ctrl+F4 close the shown one
- arrows, Home and End move between them, Enter and Space show one, Delete closes it
- Ctrl+PageDown and Ctrl+PageUp go round
- the right-click menu: Close, Close Others, Close to the Right, Close All
- an off row of the right-click menu does nothing, and a click beside the menu closes it
- a middle click on the last tab goes to Welcome
- Delete on the last tab goes to Welcome
- Ctrl+W on the last tab goes to Welcome
- Ctrl+F4 on the last tab goes to Welcome
- Close in the right-click menu of the last tab goes to Welcome
- Close All in the right-click menu of the last tab goes to Welcome
- Close All in the "..." menu beside the last tab goes to Welcome
- File > Close Editor with the last tab goes to Welcome
- File > Close All Editors with the last tab goes to Welcome
- closing a tab that is shown in italics as the last one goes to Welcome too
- Close All with a page and Welcome open leaves Welcome
- Back shows the page again that was closed as the last one
- many tabs scroll with the wheel, the shown one is in sight, and the icons at the right stay
- there is a sign that more tabs are out of sight, as the thin scroll bar of VS Code
- a long name ends in "..." and is whole in the tip
- a reload keeps the tabs, their order, the italics and the shown one
- a window without tabs starts with Welcome after a reload, as VS Code does
- "Enable Preview Editors" off: every page gets a tab of its own
- the tip of a tab in italics says how to keep it

### Back and Forward

- go through the pages, with the icons, Alt and the arrows, and [ ]
- open a page again whose tab was closed
- their tips name the key

### Icon bar

- every icon opens its place, with its side bar, and is marked
- the tips name the place and its key
- the badge counts the errors
- a second click hides the side bar, a third one shows it, and the page stays
- another icon shows the side bar when it was hidden
- on Connect AI the side bar stays, and the icon of its place opens that place, or hides it when its page is open
- with every tab closed an icon opens its page
- its right-click menu shows and hides the side bar, the panel and the second side bar
- the wheel at the bottom opens its menu inside the window, and Escape closes it

### Side bar

- System: every page of the list opens and is marked
- Code: every page of the list opens and is marked
- Problems, Changes and Packs have a list of their own
- a pane folds and opens with a click and with Enter, and stays so in another place and back
- "Shown on the Map" opens at the bottom, and its boxes can all be reached
- the filter of the parts narrows them, says when there is none, and Escape and the x empty it
- the filter of the parts stays when another place is shown
- "Collapse All" folds the groups of parts
- the search of the packs narrows them and says when there is none
- the arrow keys, Home and End go from pack to pack
- Escape empties the search of the packs, as it does the other filters
- the search of the packs stays when another place is shown, as the filter of the parts does
- the filter of the problems and its boxes change the list, and "Clear All Filters" takes it back
- its edge drags, stops at the smallest and largest size, and a double click resets it
- its edge moves with the arrow keys, and the size stays after a reload
- Ctrl+B and the icon at the top hide and show it, and a reload remembers it
