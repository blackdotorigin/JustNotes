package com.justnotes.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.justnotes.nativeapp.ui.BrandLogo
import com.justnotes.nativeapp.ui.JustNotesPalette
import com.justnotes.nativeapp.ui.JustNotesTheme
import com.justnotes.nativeapp.ui.NoteEditorScreen
import com.justnotes.nativeapp.ui.NotesHomeScreen
import com.justnotes.nativeapp.ui.NotesUiState
import com.justnotes.nativeapp.ui.NotesViewModel
import com.justnotes.nativeapp.ui.SignInScreen

class MainActivity : ComponentActivity() {
    private val notesViewModel: NotesViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            val state by notesViewModel.state.collectAsStateWithLifecycle()
            JustNotesTheme(mode = state.themeMode) {
                JustNotesApp(state, notesViewModel)
            }
        }
    }
}

private enum class AppDestination {
    RESTORING,
    SIGN_IN,
    HOME,
    EDITOR
}

@Composable
private fun JustNotesApp(state: NotesUiState, viewModel: NotesViewModel) {
    val ext = JustNotesPalette.extended
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.snackbarMessage) {
        val message = state.snackbarMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(message)
        viewModel.clearSnackbar()
    }

    val destination = when {
        state.restoring -> AppDestination.RESTORING
        state.user == null -> AppDestination.SIGN_IN
        state.isEditing -> AppDestination.EDITOR
        else -> AppDestination.HOME
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(ext.sage, ext.backdrop)
                )
            )
    ) {
        Crossfade(targetState = destination, label = "appScreen") { target ->
            when (target) {
                AppDestination.RESTORING -> RestoringScreen()
                AppDestination.SIGN_IN -> SignInScreen(state, viewModel)
                AppDestination.HOME -> NotesHomeScreen(state, viewModel)
                AppDestination.EDITOR -> NoteEditorScreen(state, viewModel)
            }
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .safeDrawingPadding()
                .padding(horizontal = 16.dp, vertical = 14.dp)
        ) { data ->
            Snackbar(
                snackbarData = data,
                shape = RoundedCornerShape(16.dp),
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary
            )
        }
    }
}

@Composable
private fun RestoringScreen() {
    val ext = JustNotesPalette.extended
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        BrandLogo(size = 64.dp)
        Spacer(Modifier.height(20.dp))
        CircularProgressIndicator(color = ext.teal)
        Spacer(Modifier.height(14.dp))
        Text(
            text = "Opening your workspace…",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
