package com.justnotes.nativeapp.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.justnotes.nativeapp.R

/** Exact JustNotes brand mark matching frontend/public/justnotes-mark.svg and the launcher icon. */
@Composable
fun BrandLogo(modifier: Modifier = Modifier, size: Dp = 44.dp) {
    Image(
        painter = painterResource(id = R.drawable.ic_justnotes_mark),
        contentDescription = "Native JustNotes",
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(size * 0.22f))
    )
}

/** Signature Sage / Blush / Night color theme dots matching the web app. */
@Composable
fun ThemeDots(
    current: AppThemeMode,
    onSelect: (AppThemeMode) -> Unit,
    modifier: Modifier = Modifier
) {
    val ext = JustNotesPalette.extended
    Surface(
        modifier = modifier,
        shape = CircleShape,
        color = ext.ivory.copy(alpha = 0.78f),
        border = BorderStroke(1.dp, ext.line)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(7.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            AppThemeMode.entries.forEach { mode ->
                val selected = mode == current
                val ringColor by animateColorAsState(
                    if (selected) ext.navy else ext.line,
                    label = "themeDotRing"
                )
                Box(
                    modifier = Modifier
                        .size(if (selected) 20.dp else 17.dp)
                        .clip(CircleShape)
                        .background(mode.swatch)
                        .border(
                            width = if (selected) 2.dp else 1.dp,
                            color = ringColor,
                            shape = CircleShape
                        )
                        .clickable { onSelect(mode) }
                )
            }
        }
    }
}

/** Hand-drawn botanical brush underline used beneath editorial headings. */
@Composable
fun BrushUnderline(modifier: Modifier = Modifier, color: Color = JustNotesPalette.extended.teal) {
    Canvas(modifier.height(10.dp)) {
        val w = size.width
        val h = size.height
        val main = Path().apply {
            moveTo(0f, h * 0.72f)
            cubicTo(w * 0.25f, h * 0.22f, w * 0.68f, h * 0.14f, w, h * 0.48f)
        }
        drawPath(
            main,
            color = color.copy(alpha = 0.52f),
            style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round)
        )
        val echo = Path().apply {
            moveTo(w * 0.08f, h * 0.88f)
            cubicTo(w * 0.34f, h * 0.52f, w * 0.72f, h * 0.42f, w * 0.94f, h * 0.68f)
        }
        drawPath(
            echo,
            color = color.copy(alpha = 0.28f),
            style = Stroke(width = 1.2.dp.toPx(), cap = StrokeCap.Round)
        )
    }
}

/** Subtle mountain & lake botanical sketch mirroring AuthPage.tsx. */
@Composable
fun BotanicalSketch(modifier: Modifier = Modifier) {
    val color = JustNotesPalette.extended.teal
    Canvas(modifier) {
        val sx = size.width / 260f
        val sy = size.height / 140f
        fun pt(x: Float, y: Float) = Offset(x * sx, y * sy)

        // Sun
        drawCircle(
            color = color.copy(alpha = 0.35f),
            radius = 20f * minOf(sx, sy),
            center = pt(202f, 36f),
            style = Stroke(width = 1.2.dp.toPx())
        )
        // Ridges
        val ridge = Path().apply {
            moveTo(10f * sx, 108f * sy)
            lineTo(66f * sx, 68f * sy)
            lineTo(98f * sx, 92f * sy)
            lineTo(148f * sx, 48f * sy)
            lineTo(186f * sx, 84f * sy)
            lineTo(222f * sx, 56f * sy)
            lineTo(254f * sx, 90f * sy)
        }
        drawPath(
            ridge,
            color = color.copy(alpha = 0.45f),
            style = Stroke(width = 1.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        )
        // Lake ripples
        val ripple1 = Path().apply {
            moveTo(22f * sx, 118f * sy)
            cubicTo(82f * sx, 112f * sy, 148f * sx, 124f * sy, 240f * sx, 118f * sy)
        }
        drawPath(
            ripple1,
            color = color.copy(alpha = 0.30f),
            style = Stroke(width = 1.1.dp.toPx(), cap = StrokeCap.Round)
        )
        val ripple2 = Path().apply {
            moveTo(64f * sx, 130f * sy)
            cubicTo(112f * sx, 126f * sy, 162f * sx, 134f * sy, 204f * sx, 129f * sy)
        }
        drawPath(
            ripple2,
            color = color.copy(alpha = 0.20f),
            style = Stroke(width = 0.9.dp.toPx(), cap = StrokeCap.Round)
        )
    }
}

/** Midnight-navy segmented pill tabs matching the web app's filter pills. */
@Composable
fun PillTabBar(
    items: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val ext = JustNotesPalette.extended
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = ext.ivory.copy(alpha = 0.72f),
        border = BorderStroke(1.dp, ext.line)
    ) {
        Row(
            modifier = Modifier.padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            items.forEachIndexed { index, label ->
                val active = index == selectedIndex
                val bg by animateColorAsState(
                    if (active) MaterialTheme.colorScheme.primary else Color.Transparent,
                    label = "pillBg"
                )
                val fg by animateColorAsState(
                    if (active) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                    label = "pillFg"
                )
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .background(bg)
                        .clickable { onSelect(index) }
                        .padding(vertical = 10.dp, horizontal = 8.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelLarge,
                        color = fg,
                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

/** Warm editorial error banner with clear icon and optional dismiss/retry action. */
@Composable
fun ErrorBanner(
    message: String?,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    AnimatedVisibility(
        visible = !message.isNullOrBlank(),
        enter = fadeIn(),
        exit = fadeOut(),
        modifier = modifier
    ) {
        if (!message.isNullOrBlank()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.errorContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.25f))
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ErrorOutline,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.error,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(10.dp))
                    Text(
                        text = message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.weight(1f)
                    )
                    if (onDismiss != null) {
                        IconButton(
                            onClick = onDismiss,
                            modifier = Modifier.size(26.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = "Dismiss",
                                tint = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}
