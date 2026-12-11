package com.williamsfyi.post.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DoneAll
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Badge
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.williamsfyi.post.ui.Avatar
import rs.ltt.android.entity.AccountName
import rs.ltt.android.ui.model.FilteredQueryViewModel

/** Quick filters (they combine) and the sort order, like Sterna's. */
data class ListFilters(
    val unread: Boolean = false,
    val starred: Boolean = false,
    val attachments: Boolean = false,
    val sort: String = FilteredQueryViewModel.SORT_NEWEST,
) {
    val isDefault get() = !unread && !starred && !attachments && sort == FilteredQueryViewModel.SORT_NEWEST
    val count get() = listOf(unread, starred, attachments).count { it }
}

/** Keeps the filters across rotation. */
val ListFiltersSaver = androidx.compose.runtime.saveable.listSaver<ListFilters, Any>(
    save = { listOf(it.unread, it.starred, it.attachments, it.sort) },
    restore = { ListFilters(it[0] as Boolean, it[1] as Boolean, it[2] as Boolean, it[3] as String) },
)

private val sorts = listOf(
    FilteredQueryViewModel.SORT_NEWEST to "Newest first",
    FilteredQueryViewModel.SORT_OLDEST to "Oldest first",
    FilteredQueryViewModel.SORT_SENDER to "Sender",
    FilteredQueryViewModel.SORT_SUBJECT to "Subject",
)

/**
 * Sterna's inbox bar: the menu, the folder with the account under it (tap to switch accounts),
 * then Filter, Sort, Search and More.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxTopBar(
    title: String,
    account: AccountName?,
    accounts: List<AccountName>,
    filters: ListFilters,
    filterable: Boolean,
    onFilters: (ListFilters) -> Unit,
    onMenu: () -> Unit,
    onSearch: () -> Unit,
    onSwitchAccount: (Long) -> Unit,
    onAddAccount: () -> Unit,
    onRefresh: () -> Unit,
    onMarkAllRead: () -> Unit,
    onSettings: () -> Unit,
) {
    var accountMenu by remember { mutableStateOf(false) }
    var filterMenu by remember { mutableStateOf(false) }
    var sortMenu by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
        navigationIcon = { IconButton(onClick = onMenu) { Icon(Icons.Outlined.Menu, "Open menu") } },
        title = {
            Column(Modifier.clickable { accountMenu = true }) {
                Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        account?.name.orEmpty(), style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Icon(Icons.Outlined.KeyboardArrowDown, "Switch account", Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DropdownMenu(accountMenu, onDismissRequest = { accountMenu = false }) {
                    accounts.forEach { a ->
                        DropdownMenuItem(
                            text = { Text(a.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            leadingIcon = { Avatar(a.name, a.name, size = 28.dp) },
                            trailingIcon = { if (a.id == account?.id) RadioButton(selected = true, onClick = null) },
                            onClick = { accountMenu = false; if (a.id != account?.id) onSwitchAccount(a.id) },
                        )
                    }
                    HorizontalDivider()
                    DropdownMenuItem(text = { Text("Add another account") }, leadingIcon = { Icon(Icons.Outlined.Add, null) }, onClick = { accountMenu = false; onAddAccount() })
                }
            }
        },
        actions = {
            if (filterable) {
                IconButton(onClick = { filterMenu = true }) {
                    BadgedBox(badge = { if (filters.count > 0) Badge { Text("${filters.count}") } }) { Icon(Icons.Outlined.FilterList, "Filter") }
                }
                DropdownMenu(filterMenu, onDismissRequest = { filterMenu = false }) {
                    Text("Show only", style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                    DropdownMenuItem(text = { Text("Unread") }, leadingIcon = { Checkbox(filters.unread, null) }, onClick = { onFilters(filters.copy(unread = !filters.unread)) })
                    DropdownMenuItem(text = { Text("Starred") }, leadingIcon = { Checkbox(filters.starred, null) }, onClick = { onFilters(filters.copy(starred = !filters.starred)) })
                    DropdownMenuItem(text = { Text("Has attachment") }, leadingIcon = { Checkbox(filters.attachments, null) }, onClick = { onFilters(filters.copy(attachments = !filters.attachments)) })
                    if (filters.count > 0) {
                        HorizontalDivider()
                        DropdownMenuItem(text = { Text("Clear filters") }, onClick = { filterMenu = false; onFilters(filters.copy(unread = false, starred = false, attachments = false)) })
                    }
                }
                IconButton(onClick = { sortMenu = true }) { Icon(Icons.AutoMirrored.Filled.Sort, "Sort") }
                DropdownMenu(sortMenu, onDismissRequest = { sortMenu = false }) {
                    Text("Sort by", style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                    sorts.forEach { (key, label) ->
                        DropdownMenuItem(
                            text = { Text(label) }, leadingIcon = { RadioButton(filters.sort == key, null) },
                            onClick = { sortMenu = false; onFilters(filters.copy(sort = key)) },
                        )
                    }
                }
            }
            IconButton(onClick = onSearch) { Icon(Icons.Outlined.Search, "Search") }
            IconButton(onClick = { more = true }) { Icon(Icons.Outlined.MoreVert, "More") }
            DropdownMenu(more, onDismissRequest = { more = false }) {
                DropdownMenuItem(text = { Text("Mark all as read") }, leadingIcon = { Icon(Icons.Outlined.DoneAll, null) }, onClick = { more = false; onMarkAllRead() })
                DropdownMenuItem(text = { Text("Refresh") }, leadingIcon = { Icon(Icons.Outlined.Refresh, null) }, onClick = { more = false; onRefresh() })
                DropdownMenuItem(text = { Text("Settings") }, leadingIcon = { Icon(Icons.Outlined.Settings, null) }, onClick = { more = false; onSettings() })
            }
        },
    )
}

/** The filters in use, each removable in one tap; the sort shows when it isn't Newest first. */
@Composable
fun FilterChips(filters: ListFilters, onChange: (ListFilters) -> Unit) {
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        @Composable fun chip(label: String, clear: () -> Unit) = FilterChip(
            selected = true, onClick = clear, label = { Text(label) },
            trailingIcon = { Icon(Icons.Outlined.Close, "Remove $label", Modifier.size(16.dp)) },
        )
        if (filters.unread) chip("Unread") { onChange(filters.copy(unread = false)) }
        if (filters.starred) chip("Starred") { onChange(filters.copy(starred = false)) }
        if (filters.attachments) chip("Has attachment") { onChange(filters.copy(attachments = false)) }
        if (filters.sort != FilteredQueryViewModel.SORT_NEWEST) {
            chip(sorts.first { it.first == filters.sort }.second) { onChange(filters.copy(sort = FilteredQueryViewModel.SORT_NEWEST)) }
        }
    }
}
