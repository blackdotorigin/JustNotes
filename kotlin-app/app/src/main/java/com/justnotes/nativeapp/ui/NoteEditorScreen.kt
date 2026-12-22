package com.justnotes.nativeapp.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CheckBox
import androidx.compose.material.icons.rounded.CheckBoxOutlineBlank
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun NoteEditorScreen(state: NotesUiState, viewModel: NotesViewModel) {
    val ext = JustNotesPalette.extended
    var showDiscardDialog by remember { mutableStateOf(false) }

    val handleBack = {
        if (state.hasUnsavedChanges) {
            showDiscardDialog = true
        } else {
            viewModel.closeEditor()
        }
    }

    BackHandler(onBack = handleBack)

    val availableTabs = remember(state.selectedNote) {
        buildList {
            add(EditorTab.NOTES)
            if (!state.selectedNote?.diagramsMd.isNullOrBlank()) add(EditorTab.DIAGRAMS)
            if (!state.selectedNote?.codeSnippetsMd.isNullOrBlank()) add(EditorTab.CODE)
        }
    }

    val activeMarkdown = when (state.editorTab) {
        EditorTab.NOTES -> state.content
        EditorTab.DIAGRAMS -> state.selectedNote?.diagramsMd.orEmpty()
        EditorTab.CODE -> state.selectedNote?.codeSnippetsMd.orEmpty()
    }

    val wordCount = remember(activeMarkdown) {
        activeMarkdown.trim().split(Regex("\\s+")).count { it.isNotEmpty() }
    }

    Scaffold(
        containerColor = Color.Transparent,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            Surface(
                color = ext.sage.copy(alpha = 0.94f),
                shadowElevation = 0.dp
            ) {
                Column {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 8.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconButton(onClick = handleBack) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = "Back",
                                tint = MaterialTheme.colorScheme.onBackground
                            )
                        }

                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            if (state.editorTab == EditorTab.NOTES) {
                                IconButton(onClick = viewModel::togglePreview) {
                                    Icon(
                                        imageVector = if (state.showPreview) Icons.Rounded.Edit else Icons.Rounded.Visibility,
                                        contentDescription = if (state.showPreview) "Edit note" else "Preview markdown",
                                        tint = ext.teal
                                    )
                                }
                            }
                            if (state.selectedNoteId != null) {
                                IconButton(onClick = viewModel::requestDeleteCurrentNote) {
                                    Icon(
                                        imageVector = Icons.Rounded.DeleteOutline,
                                        contentDescription = "Delete note",
                                        tint = ext.inkMuted
                                    )
                                }
                            }
                            Spacer(Modifier.width(4.dp))
                            Button(
                                onClick = viewModel::saveNote,
                                enabled = !state.saving && !state.loading,
                                shape = RoundedCornerShape(14.dp),
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                                modifier = Modifier.height(38.dp)
                            ) {
                                if (state.saving) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(15.dp),
                                        strokeWidth = 2.dp,
                                        color = MaterialTheme.colorScheme.onPrimary
                                    )
                                } else {
                                    Icon(Icons.Rounded.Check, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Save", style = MaterialTheme.typography.labelLarge)
                                }
                            }
                            Spacer(Modifier.width(4.dp))
                        }
                    }
                    HorizontalDivider(color = ext.line)
                }
            }
        }
    ) { padding ->
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            shape = RoundedCornerShape(24.dp),
            color = ext.ivory,
            border = BorderStroke(1.dp, ext.line)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 20.dp, vertical = 18.dp)
            ) {
                ErrorBanner(
                    message = state.error,
                    onDismiss = viewModel::dismissError,
                    modifier = Modifier.padding(bottom = 12.dp)
                )

                if (availableTabs.size > 1) {
                    PillTabBar(
                        items = availableTabs.map { it.label },
                        selectedIndex = availableTabs.indexOf(state.editorTab).coerceAtLeast(0),
                        onSelect = { idx -> viewModel.setEditorTab(availableTabs[idx]) },
                        modifier = Modifier.padding(bottom = 14.dp)
                    )
                }

                // Editorial borderless title input
                BasicTextField(
                    value = state.title,
                    onValueChange = viewModel::updateTitle,
                    textStyle = MaterialTheme.typography.headlineMedium.copy(
                        color = MaterialTheme.colorScheme.onSurface
                    ),
                    cursorBrush = SolidColor(ext.teal),
                    singleLine = false,
                    maxLines = 3,
                    decorationBox = { inner ->
                        if (state.title.isEmpty()) {
                            Text(
                                text = "Untitled note",
                                style = MaterialTheme.typography.headlineMedium,
                                color = ext.inkMuted.copy(alpha = 0.65f)
                            )
                        }
                        inner()
                    },
                    modifier = Modifier.fillMaxWidth()
                )

                Spacer(Modifier.height(8.dp))

                // Subtle metadata row
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    val kindLabel = when {
                        state.selectedNoteId == null -> "New note"
                        state.selectedNote?.isCustomNote == true -> "Personal note"
                        else -> state.selectedNote?.metadata?.channel ?: "Study pack"
                    }
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = ext.tealSoft
                    ) {
                        Text(
                            text = kindLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = ext.teal,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                    Text(
                        text = "$wordCount ${if (wordCount == 1) "word" else "words"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = ext.inkMuted
                    )
                    if (state.hasUnsavedChanges) {
                        Text(
                            text = "· Unsaved",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.tertiary
                        )
                    }
                }

                Spacer(Modifier.height(12.dp))
                HorizontalDivider(color = ext.line)
                Spacer(Modifier.height(14.dp))

                if (state.loading) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        CircularProgressIndicator(color = ext.teal)
                        Spacer(Modifier.height(12.dp))
                        Text("Opening note…", style = MaterialTheme.typography.bodyMedium, color = ext.inkMuted)
                    }
                } else if (state.showPreview || state.editorTab != EditorTab.NOTES) {
                    MarkdownPreview(
                        markdown = activeMarkdown,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .verticalScroll(rememberScrollState())
                    )
                } else {
                    BasicTextField(
                        value = state.content,
                        onValueChange = viewModel::updateContent,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(
                            color = MaterialTheme.colorScheme.onSurface,
                            lineHeight = 26.sp
                        ),
                        cursorBrush = SolidColor(ext.teal),
                        decorationBox = { inner ->
                            Box(Modifier.fillMaxSize()) {
                                if (state.content.isEmpty()) {
                                    Text(
                                        text = "Start with a thought…\n\nSupports Markdown headings, **bold**, - checklists, > quotes, and code blocks.",
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = ext.inkMuted.copy(alpha = 0.6f)
                                    )
                                }
                                inner()
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                            .verticalScroll(rememberScrollState())
                    )
                }
            }
        }
    }

    if (showDiscardDialog) {
        AlertDialog(
            onDismissRequest = { showDiscardDialog = false },
            title = { Text("Discard unsaved changes?", style = MaterialTheme.typography.headlineSmall) },
            text = { Text("You have edits that haven’t been saved yet.", style = MaterialTheme.typography.bodyMedium) },
            confirmButton = {
                Button(
                    onClick = {
                        showDiscardDialog = false
                        viewModel.closeEditor()
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError
                    ),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text("Discard")
                }
            },
            dismissButton = {
                TextButton(onClick = { showDiscardDialog = false }) {
                    Text("Keep editing")
                }
            },
            containerColor = ext.ivory,
            shape = RoundedCornerShape(24.dp)
        )
    }

    // Delete confirmation while inside editor
    val deleteTarget = state.confirmDeleteNote
    if (deleteTarget != null) {
        AlertDialog(
            onDismissRequest = { if (!state.deleting) viewModel.cancelDeleteNote() },
            title = { Text("Delete this note?", style = MaterialTheme.typography.headlineSmall) },
            text = { Text("\"${deleteTarget.title}\" will be permanently removed.", style = MaterialTheme.typography.bodyMedium) },
            confirmButton = {
                Button(
                    onClick = viewModel::confirmDeleteNote,
                    enabled = !state.deleting,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError
                    ),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text(if (state.deleting) "Deleting…" else "Delete")
                }
            },
            dismissButton = {
                TextButton(onClick = viewModel::cancelDeleteNote, enabled = !state.deleting) {
                    Text("Cancel")
                }
            },
            containerColor = ext.ivory,
            shape = RoundedCornerShape(24.dp)
        )
    }
}

/** Clean native Markdown preview supporting headings, checklists, bullets, quotes, code fences, and inline styles. */
@Composable
private fun MarkdownPreview(markdown: String, modifier: Modifier = Modifier) {
    val ext = JustNotesPalette.extended
    if (markdown.isBlank()) {
        Text(
            text = "Nothing here yet. Tap the pencil icon to start writing.",
            style = MaterialTheme.typography.bodyMedium,
            color = ext.inkMuted,
            modifier = modifier
        )
        return
    }

    val lines = remember(markdown) { markdown.replace("\r\n", "\n").split('\n') }

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val trimmed = line.trim()
            when {
                trimmed.startsWith("```") -> {
                    val lang = trimmed.removePrefix("```").trim()
                    val codeLines = mutableListOf<String>()
                    i++
                    while (i < lines.size && !lines[i].trim().startsWith("```")) {
                        codeLines.add(lines[i])
                        i++
                    }
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = ext.sageDeep,
                        border = BorderStroke(1.dp, ext.line)
                    ) {
                        Column(Modifier.padding(14.dp)) {
                            if (lang.isNotEmpty()) {
                                Text(
                                    text = lang.uppercase(),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = ext.teal,
                                    modifier = Modifier.padding(bottom = 6.dp)
                                )
                            }
                            Text(
                                text = codeLines.joinToString("\n"),
                                style = MaterialTheme.typography.bodySmall.copy(
                                    fontFamily = FontFamily.Monospace,
                                    lineHeight = 19.sp
                                ),
                                color = MaterialTheme.colorScheme.onSurface
                            )
                        }
                    }
                }
                trimmed.startsWith("# ") -> {
                    Text(
                        text = formatInlineMarkdown(trimmed.removePrefix("# ")),
                        style = MaterialTheme.typography.headlineMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(top = 6.dp)
                    )
                }
                trimmed.startsWith("## ") -> {
                    Column(Modifier.padding(top = 8.dp)) {
                        Text(
                            text = formatInlineMarkdown(trimmed.removePrefix("## ")),
                            style = MaterialTheme.typography.headlineSmall,
                            color = ext.teal
                        )
                        Spacer(Modifier.height(3.dp))
                        HorizontalDivider(color = ext.teal.copy(alpha = 0.28f), thickness = 1.dp)
                    }
                }
                trimmed.startsWith("### ") -> {
                    Text(
                        text = formatInlineMarkdown(trimmed.removePrefix("### ")),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.padding(top = 4.dp)
                    )
                }
                trimmed.startsWith("- [x] ", ignoreCase = true) || trimmed.startsWith("- [ ] ") -> {
                    val checked = trimmed.startsWith("- [x] ", ignoreCase = true)
                    val label = trimmed.drop(6)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = if (checked) Icons.Rounded.CheckBox else Icons.Rounded.CheckBoxOutlineBlank,
                            contentDescription = null,
                            tint = if (checked) ext.teal else ext.inkMuted,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = formatInlineMarkdown(label),
                            style = MaterialTheme.typography.bodyLarge.copy(
                                textDecoration = if (checked) TextDecoration.LineThrough else TextDecoration.None
                            ),
                            color = if (checked) ext.inkMuted else MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
                trimmed.startsWith("- ") || trimmed.startsWith("* ") -> {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("•", style = MaterialTheme.typography.bodyLarge, color = ext.teal, fontWeight = FontWeight.Bold)
                        Text(
                            text = formatInlineMarkdown(trimmed.drop(2)),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
                trimmed.startsWith("> ") -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(ext.peachSoft, RoundedCornerShape(10.dp))
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Box(
                            Modifier
                                .width(3.dp)
                                .height(20.dp)
                                .background(ext.teal, RoundedCornerShape(2.dp))
                        )
                        Text(
                            text = formatInlineMarkdown(trimmed.removePrefix("> ")),
                            style = MaterialTheme.typography.bodyMedium.copy(fontStyle = FontStyle.Italic),
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                trimmed == "---" || trimmed == "***" -> {
                    HorizontalDivider(color = ext.line, modifier = Modifier.padding(vertical = 4.dp))
                }
                trimmed.isEmpty() -> {
                    Spacer(Modifier.height(4.dp))
                }
                else -> {
                    Text(
                        text = formatInlineMarkdown(line),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
            }
            i++
        }
        Spacer(Modifier.height(24.dp))
    }
}

private fun formatInlineMarkdown(input: String) = buildAnnotatedString {
    var idx = 0
    while (idx < input.length) {
        when {
            input.startsWith("**", idx) -> {
                val end = input.indexOf("**", idx + 2)
                if (end > idx) {
                    pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold))
                    append(input.substring(idx + 2, end))
                    pop()
                    idx = end + 2
                } else {
                    append(input[idx])
                    idx++
                }
            }
            input[idx] == '`' -> {
                val end = input.indexOf('`', idx + 1)
                if (end > idx) {
                    pushStyle(
                        SpanStyle(
                            fontFamily = FontFamily.Monospace,
                            fontSize = 13.5.sp,
                            background = Color(0x182D7A72)
                        )
                    )
                    append(input.substring(idx + 1, end))
                    pop()
                    idx = end + 1
                } else {
                    append(input[idx])
                    idx++
                }
            }
            else -> {
                append(input[idx])
                idx++
            }
        }
    }
}
