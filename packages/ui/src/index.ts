/**
 * The building blocks of the web part of every plugin (docs/design/README.md): how something looks is decided
 * here once. They carry no texts; whoever uses them passes on what is already translated.
 */
export { Actions, Button } from './action.tsx';
export { Choice, Tabs, tabClass } from './choice.tsx';
export { Checkbox, FieldGrid, FieldSet, Form, SelectField, Steps, TextArea, TextField } from './form.tsx';
export { Icon, type IconName, pluginIcon } from './icon.tsx';
export { Detail, Entry, List, linkClass, Row, titleLink, Value } from './list.tsx';
export { Meter, Meters } from './meter.tsx';
export { Head, Note, PageTitle, Section, Stack } from './section.tsx';
export { Status, type StatusColor } from './status.tsx';
export { Table } from './table.tsx';
